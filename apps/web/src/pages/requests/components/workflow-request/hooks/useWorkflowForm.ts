import { useEffect, useMemo, useRef, useState } from 'react'
import type { RepositoryFieldDto } from '@/api/v6/folder/folder'
import formApi from '@/api/form/form'
import { uploadForOcr } from '@/api/v6/folder/folder'
import uploadAndIndexApi from '@/api/v6/uploadAndIndex'
import workflowsApiV6, {
  type StartWorkflowJsonPayload,
} from '@/api/v6/workflows'
import folderApi from '@/pages/folders/api/folderApi'
import { applyCalculatedFields } from '@/pages/form-builder/helpers/formula'
import {
  getTableFieldErrors,
  validateFormModel,
} from '@/pages/form-builder/helpers/runtimeValidation'
import {
  isFileColumnType,
  toFileList,
} from '@/pages/form-builder/helpers/tableColumnFiles'
import { uploadInstanceAttachment } from '@/pages/requests/utils/instanceAttachmentUpload'
import {
  getStartStageHiddenFieldIds,
  getStartStageReadOnlyFieldIds,
  startsFromDocument,
} from '@/pages/requests/utils/workflow.utils'
import authUserStore from '@/stores/authUserStore'
import type { AttachmentEntry } from '../components/AttachmentsPanel'
import type { LocalComment } from '../components/CommentsPanel'
import { buildStartWorkflowPayload } from '../utils/buildStartWorkflowPayload'
import {
  applyDateFieldDefaultsToFormModel,
  applyFilenamePreFillToFormModel,
  buildInitialFormModel,
  buildRepoFieldDescriptors,
  buildRepoFieldHints,
  buildRepoMetadata,
  ensureNormalizedRuntimeFormJson,
  extractOcrText,
  fillRepoMetadataFromTableRow,
  getDependentChildFieldIds,
  getMissingMandatoryFieldIds,
  getMissingMandatoryFieldsList,
  hydrateFormModel,
  mapOcrFieldsToModel,
  resolveRuntimeFieldType,
  withoutRequestNumberMandatory,
} from '../utils/fieldRendering'
import { resolveFormLayout } from '../utils/formLayout'

export const readStartedInstanceId = (data: unknown): string | null => {
  if (data == null) return null
  if (typeof data === 'number') return String(data)
  if (typeof data === 'string') {
    const text = data.trim()
    if (!text) return null
    if (text.startsWith('{') || text.startsWith('[')) {
      try {
        return readStartedInstanceId(JSON.parse(text))
      } catch {
        return null
      }
    }
    return text
  }
  if (typeof data !== 'object') return null
  const record = data as Record<string, any>
  const direct =
    record.instanceId ||
    record.workflowInstanceId ||
    record.processId ||
    record.id
  if (direct != null && direct !== '') return String(direct)
  const nested = Array.isArray(record.items) ? record.items[0] : record.data
  if (nested && nested !== data) return readStartedInstanceId(nested)
  return null
}

// Resolves a workflow's form (via its formId) and drives the fill-and-submit
// lifecycle for creating a new request against it, per the "Normal
// Workflow — Frontend Integration Guide" (PR #40, Aug 2026): the button
// always maps to POST /Workflows/{id}/start/json — the backend completes
// START with a fixed review of "Submit" itself, so there's no per-workflow
// action name to surface here (that only applies later, at move-next).
//
// File uploads are two-phase, per the repository's own field rules (which
// carry a real isMandatory flag — the form's own fields don't):
//  1. On selection: uploadForOcr (OCR-only, nothing persisted) against the
//     REPOSITORY's field names, auto-filling matching form fields.
//  2. On submit: block if any repository-mandatory field is still empty;
//     otherwise uploadWithOcr each pending file (this is what actually
//     stages it) to get the real fileId used in `stagedFiles`.
export interface UseWorkflowFormOptions {
  fileName?: string
  isRaiseTicket?: boolean
  viewerItemId?: string
  viewerRepositoryId?: string
}

interface FormRecord {
  description?: string
  formJson?: { panels?: any[]; settings?: { rules?: any[] } }
  layout?: string
  name?: string
  type?: string
}

export const useWorkflowForm = (
  workflow: any,
  options?: UseWorkflowFormOptions,
) => {
  const [form, setForm] = useState<FormRecord | null>(null)
  const [isLoadingForm, setIsLoadingForm] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [formModel, setFormModel] = useState<Record<string, any>>({})
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState(null as string | null)
  const [hasAttemptedSubmit, setHasAttemptedSubmit] = useState(false)
  // Bumped on every submit click so the form can reopen sections with errors.
  const [submitAttempt, setSubmitAttempt] = useState(0)
  const [attachments, setAttachments] = useState<AttachmentEntry[]>([])
  const [isUploadingAttachment, setIsUploadingAttachment] = useState(false)
  const [comments, setComments] = useState<LocalComment[]>([])
  const [commentDraft, setCommentDraft] = useState('')
  const [repositoryFields, setRepositoryFields] = useState<
    RepositoryFieldDto[]
  >([])

  const parsedWorkflowJson = useMemo(() => {
    if (!workflow) return null
    if (workflow.workflowJson && typeof workflow.workflowJson === 'string') {
      try {
        return JSON.parse(workflow.workflowJson)
      } catch {
        return null
      }
    }
    return workflow.workflowJson || null
  }, [workflow])

  const parsedFlowJson = useMemo(() => {
    if (!workflow) return null
    if (workflow.flowJson && typeof workflow.flowJson === 'string') {
      try {
        return JSON.parse(workflow.flowJson)
      } catch {
        return null
      }
    }
    return workflow.flowJson || null
  }, [workflow])

  const repositoryId = useMemo(
    () =>
      options?.viewerRepositoryId ??
      workflow?.repositoryId ??
      workflow?.settings?.general?.initiateUsing?.repositoryId ??
      parsedWorkflowJson?.settings?.general?.initiateUsing?.repositoryId ??
      parsedFlowJson?.settings?.general?.initiateUsing?.repositoryId ??
      workflow?.folder ??
      null,
    [options?.viewerRepositoryId, workflow, parsedWorkflowJson, parsedFlowJson],
  )

  const formId = useMemo(
    () =>
      workflow?.formId ??
      workflow?.wFormId ??
      workflow?.settings?.general?.initiateUsing?.formId ??
      parsedWorkflowJson?.settings?.general?.initiateUsing?.formId ??
      parsedFlowJson?.settings?.general?.initiateUsing?.formId ??
      workflow?.form ??
      '',
    [workflow, parsedWorkflowJson, parsedFlowJson],
  )

  useEffect(() => {
    let cancelled = false

    const load = async () => {
      setIsLoadingForm(true)
      setLoadError(null)

      const fallbackWorkflowForm =
        workflow?.formJson?._json ??
        workflow?.formJson?.formJson ??
        workflow?.formJson

      if (!formId) {
        if (fallbackWorkflowForm) {
          const normalizedJson =
            ensureNormalizedRuntimeFormJson(fallbackWorkflowForm)
          if (normalizedJson.panels?.length > 0) {
            const normalizedForm: FormRecord = {
              ...workflow,
              formJson: {
                ...((typeof fallbackWorkflowForm === 'object' &&
                  fallbackWorkflowForm) ||
                  {}),
                panels: normalizedJson.panels,
                settings: {
                  ...normalizedJson.settings,
                  ...((typeof fallbackWorkflowForm === 'object' &&
                    fallbackWorkflowForm?.settings) ||
                    {}),
                  rules: normalizedJson.rules,
                },
              },
            }
            if (!cancelled) {
              setForm(normalizedForm)
              setFormModel(
                hydrateFormModel(normalizedJson.panels, null, {
                  formRules: normalizedJson.rules,
                  initialDefaults: buildInitialFormModel(normalizedJson.panels),
                }),
              )
              setIsLoadingForm(false)
            }
            return
          }
        }
        // A workflow started from a document alone needs no form.
        if (startsFromDocument(workflow)) {
          if (!cancelled) {
            setForm({ formJson: { panels: [] } })
            setFormModel({})
            setIsLoadingForm(false)
          }
          return
        }
        if (!cancelled) {
          setLoadError('This workflow has no form configured.')
          setIsLoadingForm(false)
        }
        return
      }

      const { data, error } = await formApi.getFormDataById(String(formId))
      if (cancelled) return

      if (error || !data) {
        if (fallbackWorkflowForm) {
          const normalizedJson =
            ensureNormalizedRuntimeFormJson(fallbackWorkflowForm)
          if (normalizedJson.panels?.length > 0) {
            const normalizedForm: FormRecord = {
              ...workflow,
              formJson: {
                ...((typeof fallbackWorkflowForm === 'object' &&
                  fallbackWorkflowForm) ||
                  {}),
                panels: normalizedJson.panels,
                settings: {
                  ...normalizedJson.settings,
                  ...((typeof fallbackWorkflowForm === 'object' &&
                    fallbackWorkflowForm?.settings) ||
                    {}),
                  rules: normalizedJson.rules,
                },
              },
            }
            setForm(normalizedForm)
            setFormModel(
              hydrateFormModel(normalizedJson.panels, null, {
                formRules: normalizedJson.rules,
                initialDefaults: buildInitialFormModel(normalizedJson.panels),
              }),
            )
            setIsLoadingForm(false)
            return
          }
        }
        setLoadError(error || 'Failed to load the form for this workflow.')
        setIsLoadingForm(false)
        return
      }

      const rawFormSource = data?._json ?? data?.formJson ?? data
      const normalizedJson = ensureNormalizedRuntimeFormJson(rawFormSource)
      const normalizedForm: FormRecord = {
        ...data,
        formJson: {
          ...((typeof rawFormSource === 'object' && rawFormSource) || {}),
          panels: normalizedJson.panels,
          settings: {
            ...normalizedJson.settings,
            ...((typeof rawFormSource === 'object' &&
              rawFormSource?.settings) ||
              {}),
            rules: normalizedJson.rules,
          },
        },
      }

      setForm(normalizedForm)
      setFormModel(
        hydrateFormModel(normalizedJson.panels, null, {
          formRules: normalizedJson.rules,
          initialDefaults: buildInitialFormModel(normalizedJson.panels),
        }),
      )
      setIsLoadingForm(false)
    }

    load()
    return () => {
      cancelled = true
    }
  }, [formId, workflow])

  useEffect(() => {
    if (!repositoryId) {
      setRepositoryFields([])
      return
    }
    let cancelled = false
    folderApi
      .getRepositoryFullData(String(repositoryId))
      .then((repo) => {
        if (!cancelled) setRepositoryFields(repo?.fields || [])
      })
      .catch(() => {
        if (!cancelled) setRepositoryFields([])
      })
    return () => {
      cancelled = true
    }
  }, [repositoryId])

  const panels = useMemo(() => form?.formJson?.panels || [], [form])
  const formRules = useMemo(() => form?.formJson?.settings?.rules || [], [form])
  const formLayout = useMemo(() => resolveFormLayout(form?.formJson), [form])
  const repoFieldHints = useMemo(
    () => buildRepoFieldHints(repositoryFields),
    [repositoryFields],
  )
  const repoFieldDescriptors = useMemo(
    () =>
      withoutRequestNumberMandatory(
        buildRepoFieldDescriptors(repositoryFields, panels),
      ),
    [repositoryFields, panels],
  )
  // Every file the user has uploaded so far — sidebar attachments and
  // field-level FILE_UPLOAD/IMAGE_UPLOAD values alike — used to drive the
  // split-view file preview and to decide whether to show it at all.
  const uploadedFiles = useMemo(() => {
    const fromAttachments = attachments
      .filter((a) => a.rawFile || a.fileId)
      .map((a) => ({
        fileName: a.fileName,
        key: `attachment:${a.localId}`,
        rawFile: a.rawFile,
        fileId: a.fileId,
        repositoryId: (a as any).repositoryId || repositoryId,
      }))
    const fromFields = panels.flatMap((panel: any) =>
      (panel.fields || [])
        .filter((field: any) => {
          const resolvedType = resolveRuntimeFieldType(field)
          return (
            (resolvedType === 'FILE_UPLOAD' ||
              resolvedType === 'IMAGE_UPLOAD') &&
            (formModel[field.id]?.rawFile || formModel[field.id]?.fileId)
          )
        })
        .map((field: any) => ({
          fileName: formModel[field.id].fileName,
          key: `field:${field.id}`,
          rawFile: formModel[field.id].rawFile,
          fileId: formModel[field.id].fileId,
          repositoryId: formModel[field.id].repositoryId || repositoryId,
        })),
    )
    return [...fromAttachments, ...fromFields]
  }, [attachments, panels, formModel, repositoryId])

  const hasUploadedFile = uploadedFiles.length > 0
  const pendingUploadFileName =
    uploadedFiles.find((file) => file.rawFile)?.fileName || ''

  const missingMandatoryFieldIds = useMemo(
    () =>
      getMissingMandatoryFieldIds(repoFieldDescriptors, panels, formModel, {
        formRules,
        hasUploadedFile,
      }),
    [repoFieldDescriptors, panels, formModel, hasUploadedFile, formRules],
  )

  // The Upload step only indexes the file, so it checks the repository
  // (folder) fields alone; the form's own required fields are checked on submit.
  const missingRepoMandatoryFieldIds = useMemo(
    () =>
      getMissingMandatoryFieldIds(repoFieldDescriptors, panels, formModel, {
        formRules,
        hasUploadedFile,
        repoOnly: true,
      }),
    [repoFieldDescriptors, panels, formModel, hasUploadedFile, formRules],
  )

  // Same as folder / inbox indexing: fill empty Filename from the uploaded
  // file (without extension) and empty Year / Month with today's, so those
  // mandatory fields are ready in the repository-field list instead of
  // sitting blank at the bottom.
  useEffect(() => {
    if (!pendingUploadFileName || repoFieldDescriptors.length === 0) return
    setFormModel((prev) => {
      const patched = applyDateFieldDefaultsToFormModel(
        applyFilenamePreFillToFormModel(
          prev,
          repoFieldDescriptors,
          pendingUploadFileName,
        ),
        repoFieldDescriptors,
      )
      if (patched === prev) return prev
      return applyCalculatedFields(panels, patched, formRules)
    })
  }, [panels, pendingUploadFileName, repoFieldDescriptors, formRules])

  // True while any pending (unstaged) file's own OCR phase-1 pass is still
  // in flight — drives the "Extracting…" loading state.
  const isExtractingOcr = useMemo(() => {
    const pendingAttachment = attachments.some(
      (a) => a.rawFile && !a.fileId && !a.ocrChecked,
    )
    if (pendingAttachment) return true
    return panels.some((panel: any) =>
      (panel.fields || []).some((field: any) => {
        const resolvedType = resolveRuntimeFieldType(field)
        if (resolvedType !== 'FILE_UPLOAD' && resolvedType !== 'IMAGE_UPLOAD')
          return false
        const value = formModel[field.id]
        return Boolean(value?.rawFile && !value?.fileId && !value?.ocrChecked)
      }),
    )
  }, [attachments, panels, formModel, repositoryId])

  // True once OCR has finished but couldn't fill every repo-mandatory field
  // on its own — staging is then blocked until the user fills the rest and
  // explicitly confirms via confirmUpload(), rather than firing the moment
  // the fields happen to become non-empty (see the decide-once effect below).
  const [needsManualUpload, setNeedsManualUpload] = useState(false)

  // Mirrors a value between a repo field's own slot and its matching form
  // field's slot (same name), whichever one wasn't just written to — so it
  // doesn't matter whether the edit came from RepoFieldsPanel or the plain
  // WorkflowFormRenderer, the other view stays in sync when the user
  // switches back to it.
  const setFieldValue = (fieldId: string, value: any) => {
    setFormModel((prev) => {
      const next = { ...prev, [fieldId]: value }
      const descriptor = repoFieldDescriptors.find(
        (d) => d.fieldId === fieldId || d.matchedFieldId === fieldId,
      )
      if (descriptor) {
        next[descriptor.fieldId] = value
        if (descriptor.matchedFieldId) next[descriptor.matchedFieldId] = value
      }
      const dependentChildIds = getDependentChildFieldIds(fieldId, panels)
      for (const childId of dependentChildIds) {
        delete next[childId]
      }
      return applyCalculatedFields(panels, next, formRules)
    })
  }

  // Auto-fills any form fields an OCR pass recognized (matched by label),
  // without clobbering values the user already typed. Shared by both the
  // sidebar Attachments upload and any field-level FILE_UPLOAD's own OCR
  // pass, so results from either land the same way.
  const applyOcrFieldList = (
    ocrFieldList: { name?: string; value?: string }[] | undefined,
  ) => {
    const ocrPatch = mapOcrFieldsToModel(panels, ocrFieldList)
    if (Object.keys(ocrPatch).length === 0) return
    setFormModel((prev) => {
      const next = { ...prev }
      for (const [key, value] of Object.entries(ocrPatch)) {
        const existing = next[key]
        if (
          existing === undefined ||
          existing === null ||
          String(existing).trim() === ''
        ) {
          next[key] = value
        }
      }
      return applyCalculatedFields(panels, next, formRules)
    })
  }

  // Phase 1: OCR-only peek, nothing staged yet. Adds the file to the list
  // immediately (optimistic) and fills in whatever OCR recognizes.
  const addAttachment = async (files: FileList | File[] | null) => {
    const list = files ? Array.from(files) : []
    if (list.length === 0 || !repositoryId) return

    setIsUploadingAttachment(true)
    for (const file of list) {
      const localId = crypto.randomUUID()
      setAttachments((prev) => [
        ...prev,
        {
          addedAt: new Date().toISOString(),
          fileName: file.name,
          localId,
          ocrChecked: false,
          rawFile: file,
          repositoryId: String(repositoryId),
          size: file.size,
        },
      ])

      const { data, error } = await uploadForOcr(
        String(repositoryId),
        file,
        repoFieldHints,
      )
      if (!error && data) applyOcrFieldList(data.ocrFieldList)
      setAttachments((prev) =>
        prev.map((a) =>
          a.localId === localId
            ? {
                ...a,
                ...(!error && data
                  ? { ocrFieldList: data.ocrFieldList, ocrJson: data.ocrJson }
                  : {}),
                ocrChecked: true,
              }
            : a,
        ),
      )
    }
    setIsUploadingAttachment(false)
  }

  const removeAttachment = (localId: string) => {
    setAttachments((prev) => prev.filter((a) => a.localId !== localId))
  }

  const addComment = () => {
    const text = commentDraft.trim()
    if (!text) return
    setComments((prev) => [
      ...prev,
      { createdAt: new Date().toISOString(), id: crypto.randomUUID(), text },
    ])
    setCommentDraft('')
  }

  // Phase 2: actually stage every pending file (uploadWithOcr) so it has a
  // real fileId for `stagedFiles`. Only called from submit(), after the
  // mandatory-field check passes.
  const stagePendingFiles = async (): Promise<{
    attachments: AttachmentEntry[]
    formModel: Record<string, any>
  }> => {
    const stagedAttachments: AttachmentEntry[] = []
    for (const attachment of attachments) {
      if (attachment.fileId || !attachment.rawFile) {
        stagedAttachments.push(attachment)
        continue
      }
      const { data, error } = await uploadAndIndexApi.uploadWithOcr({
        fields: repoFieldHints,
        file: attachment.rawFile,
        metadata: buildRepoMetadata(
          repositoryFields,
          panels,
          formModel,
          attachment.fileName,
        ),
        ocrFieldList: attachment.ocrFieldList,
        ocrJson: attachment.ocrJson,
        ocrText: extractOcrText(attachment.ocrJson),
        repositoryId: attachment.repositoryId,
      })
      if (error || !data) {
        throw new Error(error || `Failed to upload ${attachment.fileName}.`)
      }
      stagedAttachments.push({
        ...attachment,
        fileId: data.fileId,
        repositoryId: data.repositoryId || attachment.repositoryId,
      })
    }

    const nextFormModel = { ...formModel }
    for (const panel of panels) {
      for (const field of panel.fields || []) {
        if (field.type !== 'FILE_UPLOAD' && field.type !== 'IMAGE_UPLOAD')
          continue
        const value = nextFormModel[field.id]
        if (!value || value.fileId || !value.rawFile) continue

        const { data, error } = await uploadAndIndexApi.uploadWithOcr({
          fields: repoFieldHints,
          file: value.rawFile,
          metadata: buildRepoMetadata(
            repositoryFields,
            panels,
            formModel,
            value.fileName,
          ),
          ocrFieldList: value.ocrFieldList,
          ocrJson: value.ocrJson,
          ocrText: extractOcrText(value.ocrJson),
          repositoryId: value.repositoryId || repositoryId,
        })
        if (error || !data) {
          throw new Error(error || `Failed to upload ${value.fileName}.`)
        }
        nextFormModel[field.id] = {
          fileId: data.fileId,
          fileName: value.fileName,
          repositoryId: data.repositoryId || value.repositoryId,
        }
      }
    }

    // Also stage any files attached inside table / dynamic_table rows
    for (const panel of panels) {
      for (const field of panel.fields || []) {
        const fieldType = String(field.type || '').toUpperCase()
        if (fieldType !== 'TABLE' && fieldType !== 'DYNAMIC_TABLE') continue
        const rows = nextFormModel[field.id]
        if (!Array.isArray(rows) || rows.length === 0) continue

        const tableColumns = field.settings?.specific?.tableColumns || []
        let rowsUpdated = false
        const updatedRows = []

        for (const row of rows) {
          if (!row || typeof row !== 'object') {
            updatedRows.push(row)
            continue
          }
          const nextRow = { ...row }
          let rowUpdated = false

          for (const [colKey, cellVal] of Object.entries(nextRow)) {
            if (!cellVal || typeof cellVal !== 'object') continue

            const stageCellFile = async (fileObj: any) => {
              if (!fileObj || typeof fileObj !== 'object') return fileObj
              if (fileObj.fileId || !fileObj.rawFile) return fileObj

              const { data, error } = await uploadAndIndexApi.uploadWithOcr({
                fields: repoFieldHints,
                file: fileObj.rawFile,
                metadata: buildRepoMetadata(
                  repositoryFields,
                  panels,
                  formModel,
                  fileObj.fileName || fileObj.name,
                ),
                ocrFieldList: fileObj.ocrFieldList,
                ocrJson: fileObj.ocrJson,
                ocrText: extractOcrText(fileObj.ocrJson),
                repositoryId: fileObj.repositoryId || repositoryId,
              })
              if (error || !data) {
                throw new Error(
                  error ||
                    `Failed to upload ${fileObj.fileName || fileObj.name || 'file'}.`,
                )
              }
              return {
                fileId: data.fileId,
                fileName: fileObj.fileName || fileObj.name,
                fileSize: fileObj.fileSize ?? fileObj.size,
                repositoryId:
                  data.repositoryId || fileObj.repositoryId || repositoryId,
              }
            }

            if (Array.isArray(cellVal)) {
              const hasUnstaged = cellVal.some(
                (item) => item?.rawFile && !item?.fileId,
              )
              if (hasUnstaged) {
                const stagedList = []
                for (const item of cellVal) {
                  stagedList.push(await stageCellFile(item))
                }
                nextRow[colKey] = stagedList
                rowUpdated = true
              }
            } else if ((cellVal as any).rawFile && !(cellVal as any).fileId) {
              nextRow[colKey] = await stageCellFile(cellVal)
              rowUpdated = true
            }
          }

          if (rowUpdated) rowsUpdated = true
          updatedRows.push(nextRow)
        }

        if (rowsUpdated) {
          nextFormModel[field.id] = updatedRows
        }
      }
    }

    return { attachments: stagedAttachments, formModel: nextFormModel }
  }

  // Shared by the auto-stage effect below and submit()'s own fallback call,
  // so a file never gets uploadWithOcr'd twice if both fire around the same
  // render (e.g. the last mandatory field is filled right as the user hits
  // Submit).
  const stagingPromiseRef = useRef<ReturnType<typeof stagePendingFiles> | null>(
    null,
  )
  const stageAllPendingFiles = () => {
    if (!stagingPromiseRef.current) {
      stagingPromiseRef.current = stagePendingFiles().finally(() => {
        stagingPromiseRef.current = null
      })
    }
    return stagingPromiseRef.current
  }

  // Only counts a file as ready to auto-stage once its own phase-1 OCR
  // (uploadForOcr) has resolved — otherwise the auto-stage effect below can
  // fire uploadWithOcr, and build its `metadata`, off a formModel that
  // hasn't been filled in yet (see ocrChecked on AttachmentEntry).
  const hasPendingFiles = () => {
    const pendingAttachment = attachments.some(
      (a) => a.rawFile && !a.fileId && a.ocrChecked,
    )
    if (pendingAttachment) return true
    return panels.some((panel) =>
      (panel.fields || []).some((field: any) => {
        const fieldType = String(field.type || '').toUpperCase()
        if (fieldType === 'FILE_UPLOAD' || fieldType === 'IMAGE_UPLOAD') {
          const value = formModel[field.id]
          return Boolean(value?.rawFile && !value?.fileId && value?.ocrChecked)
        }
        return false
      }),
    )
  }

  // Decides — once, right as OCR finishes for the current batch of pending
  // files — whether to auto-stage (uploadWithOcr) or hand off to the user:
  // if OCR alone filled every repo-mandatory field, stage immediately; if
  // not, flip needsManualUpload and STOP — filling in the rest by hand
  // afterward must not silently trigger staging, only the Upload button
  // (confirmUpload) does. A new pending file restarts the decision.
  const decidedForCurrentBatchRef = useRef(false)
  useEffect(() => {
    if (isExtractingOcr) {
      decidedForCurrentBatchRef.current = false
      return
    }
    if (!hasPendingFiles()) return
    if (decidedForCurrentBatchRef.current) return

    // Don't decide until Filename / Year / Month have been seeded — otherwise
    // a mandatory one looks empty and jumps the user to the indexing list
    // even though we already know the value.
    const withFilename = applyDateFieldDefaultsToFormModel(
      applyFilenamePreFillToFormModel(
        formModel,
        repoFieldDescriptors,
        pendingUploadFileName,
      ),
      repoFieldDescriptors,
    )
    if (withFilename !== formModel) {
      setFormModel(applyCalculatedFields(panels, withFilename))
      return
    }

    decidedForCurrentBatchRef.current = true

    if (missingRepoMandatoryFieldIds.size > 0) {
      setNeedsManualUpload(true)
      return
    }

    stageAllPendingFiles()
      .then((staged) => {
        setAttachments(staged.attachments)
        setFormModel(staged.formModel)
      })
      .catch((e: unknown) => {
        const message =
          e instanceof Error ? e.message : 'Failed to upload attachment(s).'
        setSubmitError(message)
      })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isExtractingOcr, missingRepoMandatoryFieldIds, attachments, formModel])

  // Manual counterpart to the auto-stage path above — called from the
  // Upload button once the user has filled in whatever OCR missed.
  const confirmUpload = async (): Promise<{ success: boolean }> => {
    if (missingRepoMandatoryFieldIds.size > 0) return { success: false }
    try {
      const staged = await stageAllPendingFiles()
      setAttachments(staged.attachments)
      setFormModel(staged.formModel)
      setNeedsManualUpload(false)
      return { success: true }
    } catch (e: unknown) {
      const message =
        e instanceof Error ? e.message : 'Failed to upload attachment(s).'
      setSubmitError(message)
      return { success: false }
    }
  }

  // Called from the Cancel button — drops every pending (unstaged) file,
  // closing out the upload attempt without touching any already-staged
  // files or values the user typed in elsewhere.
  const cancelPendingUpload = () => {
    setAttachments((prev) => prev.filter((a) => a.fileId || !a.rawFile))
    setFormModel((prev) => {
      const next = { ...prev }
      for (const panel of panels) {
        for (const field of panel.fields || []) {
          const fieldType = String(field.type || '').toUpperCase()
          if (fieldType === 'FILE_UPLOAD' || fieldType === 'IMAGE_UPLOAD') {
            const value = next[field.id]
            if (value?.rawFile && !value?.fileId) delete next[field.id]
          } else if (fieldType === 'TABLE' || fieldType === 'DYNAMIC_TABLE') {
            const rows = next[field.id]
            if (Array.isArray(rows)) {
              next[field.id] = rows.map((row: any) => {
                if (!row || typeof row !== 'object') return row
                const cleanRow = { ...row }
                for (const [colKey, cellVal] of Object.entries(cleanRow)) {
                  if (Array.isArray(cellVal)) {
                    cleanRow[colKey] = cellVal.filter(
                      (item) => item?.fileId || !item?.rawFile,
                    )
                  } else if (
                    cellVal &&
                    typeof cellVal === 'object' &&
                    (cellVal as any).rawFile &&
                    !(cellVal as any).fileId
                  ) {
                    delete cleanRow[colKey]
                  }
                }
                return cleanRow
              })
            }
          }
        }
      }
      return next
    })
    setNeedsManualUpload(false)
    decidedForCurrentBatchRef.current = false
  }

  /**
   * Required fields still empty on the start form, leaving out the ones the start stage hides or
   * locks. `skipFormChecks`: only repository fields count (the form itself wasn't picked).
   */
  const startMissingFields = (skipFormChecks = false) => {
    // Fields (or whole panels) the start stage hides from this user are not
    // shown, so they must never block the submit.
    const stageHidden = getStartStageHiddenFieldIds(
      workflow,
      panels,
      String(authUserStore.getState().session?.id || ''),
    )
    // Fields the start stage locks (edit access Custom / V5 Partial) can't be
    // filled here, so they don't block the submit either.
    for (const id of getStartStageReadOnlyFieldIds(
      workflow,
      panels,
      String(authUserStore.getState().session?.id || ''),
    )) {
      stageHidden.add(id)
    }
    // A mandatory repository field is reported under its own `__repo__` id as
    // well as the id of the form field it maps to. When the start stage hides
    // that form field (e.g. "Selected Supplier" on a later Sourcing stage),
    // the repo entry must not block the submit either.
    const stageHiddenRepoIds = new Set(
      repoFieldDescriptors
        .filter(
          (d) => d.matchedFieldId && stageHidden.has(String(d.matchedFieldId)),
        )
        .map((d) => d.fieldId),
    )
    const missingList = getMissingMandatoryFieldsList(
      repoFieldDescriptors,
      panels,
      formModel,
      { formRules, hasUploadedFile },
    ).filter(
      (m) =>
        !stageHidden.has(String(m.id)) &&
        !stageHiddenRepoIds.has(String(m.id)) &&
        // An unpicked form's own fields never block; repository fields still do.
        (!skipFormChecks || String(m.id).startsWith('__repo__')),
    )
    return { missingList, stageHidden }
  }

  /** Multi-form "Continue": the start form's missing fields, highlighted the same way Submit does. */
  const checkFormBeforeLeaving = () => {
    // Document (repository) fields are checked at Submit, not when moving between forms.
    const missingList = startMissingFields().missingList.filter(
      (m) => !String(m.id).startsWith('__repo__'),
    )
    if (missingList.length > 0) {
      setHasAttemptedSubmit(true)
      setSubmitAttempt((n) => n + 1)
    }
    return missingList
  }

  /**
   * `forms`: multi-form workflows send every connected form with the start. `skipFormChecks`: the
   * workflow's first form (the one this hook renders) wasn't picked, so its fields don't block the
   * submit and its values aren't sent.
   */
  const submit = async (
    multi?: {
      forms: NonNullable<StartWorkflowJsonPayload['forms']>
      skipFormChecks: boolean
    },
    /** The first step's action the requester picked. */
    startAction?: string,
  ) => {
    const skipFormChecks = Boolean(multi?.skipFormChecks)
    setHasAttemptedSubmit(true)
    setSubmitAttempt((n) => n + 1)

    if (!workflow?.id) {
      const errorMsg = 'Workflow ID is missing. Cannot start workflow.'
      setSubmitError(errorMsg)
      return { error: errorMsg, success: false }
    }

    const { missingList, stageHidden } = startMissingFields(skipFormChecks)
    if (missingList.length > 0) {
      // A repo field and the form field it maps to share one label — count
      // them once.
      const missing = Array.from(new Set(missingList.map((m) => m.label)))
      const errorMsg = `Please fill in required field(s): ${missing.join(', ')}`
      setSubmitError(errorMsg)
      return {
        error: errorMsg,
        missingFieldIds: missingList.map((m) => m.id),
        missingFieldLabels: missing,
        missingFields: missingList.map((m) => ({ id: m.id, label: m.label })),
        success: false,
      }
    }

    // Table columns have rules beyond "required" (content rules, ranges, date /
    // time / currency / file limits, conditional mandatory). They are shown
    // inline after a submit attempt, so they must also stop the submit.
    const visiblePanels = panels.map((panel: any) => ({
      ...panel,
      fields: (panel.fields || []).filter(
        (f: any) => !stageHidden.has(String(f.id)),
      ),
    }))
    const tableErrors = skipFormChecks
      ? []
      : getTableFieldErrors(visiblePanels, formModel, {
          formRules,
        })
    if (tableErrors.length > 0) {
      const errorMsg = `Please correct: ${tableErrors.join(' | ')}`
      setSubmitError(errorMsg)
      return { error: errorMsg, success: false }
    }

    // Field formats (email, phone, number range, length, pattern, ...) shown
    // inline under each field also stop the submit, before anything is sent.
    const invalidFields = skipFormChecks
      ? []
      : getInvalidFormatFields(visiblePanels, formModel, formRules)
    if (invalidFields.length > 0) {
      const errorMsg = `Please correct: ${invalidFields
        .map((f) => `${f.label} (${f.error})`)
        .join(', ')}`
      setSubmitError(errorMsg)
      return {
        error: errorMsg,
        invalidFieldIds: invalidFields.map((f) => f.id),
        success: false,
      }
    }

    setIsSubmitting(true)
    setSubmitError(null)
    // What the caller keeps as a draft when the server refuses the request
    let snapshot = { attachments, comments, formModel }
    try {
      let staged: {
        attachments: AttachmentEntry[]
        formModel: Record<string, any>
      }
      try {
        staged = await stageAllPendingFiles()
      } catch (e: unknown) {
        setIsSubmitting(false)
        const message =
          e instanceof Error ? e.message : 'Failed to upload attachment(s).'
        setSubmitError(message)
        return { error: message, success: false }
      }
      setAttachments(staged.attachments)
      setFormModel(staged.formModel)
      snapshot = { ...staged, comments }

      // The start payload only has one free-text `context` field — fold the
      // locally composed comments into it, in order. Every attachment is
      // staged by this point (stagePendingFiles threw above otherwise), but
      // the type is still Optional<fileId> — filter defensively rather than
      // assert.
      const context = comments.map((c) => c.text).join('\n\n')
      const stagedAttachmentFiles = staged.attachments
        .filter((a): a is AttachmentEntry & { fileId: string } => !!a.fileId)
        .map((a) => ({
          fileId: a.fileId,
          fileName: a.fileName,
          repositoryId: a.repositoryId,
        }))
      const payload = {
        ...buildStartWorkflowPayload(
          panels,
          staged.formModel,
          stagedAttachmentFiles,
          context,
        ),
        ...(startAction ? { startAction } : {}),
      }

      let resData, resError
      let requestKept = false

      if (
        options?.isRaiseTicket &&
        options.viewerRepositoryId &&
        options.viewerItemId
      ) {
        const { data, error } = await workflowsApiV6.raiseTicket(
          String(workflow.id),
          {
            context: context || null,
            envType: null,
            fileName: options.fileName,
            formData: payload.formData,
            itemId: options.viewerItemId,
            repositoryId: options.viewerRepositoryId,
          },
        )
        resData = data
        resError = error
      } else {
        const {
          data,
          error,
          requestKept: kept,
        } = await workflowsApiV6.startWorkflowJson(
          String(workflow.id),
          multi
            ? {
                ...payload,
                // First form not picked: send none of its values or field files, only
                // the sidebar attachments (no fieldId), even if something was typed in it.
                formData: skipFormChecks ? {} : payload.formData,
                // A filled form sent without values is this hook's form: use its payload.
                forms: multi.forms.map((f) =>
                  f.filled && f.formData === undefined
                    ? { ...f, formData: payload.formData }
                    : f,
                ),
                stagedFiles: skipFormChecks
                  ? (payload.stagedFiles ?? []).filter((f) => !f.fieldId)
                  : payload.stagedFiles,
              }
            : payload,
        )
        resData = data
        resError = error
        requestKept = Boolean(kept)
      }

      if (resError) {
        setIsSubmitting(false)
        setSubmitError(resError)
        // No draft when submitting it again would duplicate the request, or
        // for a raised ticket, whose document a draft does not carry.
        const draft =
          requestKept || options?.isRaiseTicket ? undefined : snapshot
        return { draft, error: resError, requestKept, success: false }
      }

      const pendingComments = comments
        .map((comment) => comment.text.trim())
        .filter(Boolean)
      const instanceId = readStartedInstanceId(resData)
      let commentError = ''

      // Files picked in table file columns can be attached to the started
      // request like sidebar attachments, with the row's values as their
      // repository metadata. Off by default: while a file is linked to the
      // request the backend rewrites the table (file cell = item id, the other
      // columns cleared). Enable with localStorage 'attachTableFiles' = '1' once
      // that is fixed.
      const attachTableFiles = (() => {
        try {
          return localStorage.getItem('attachTableFiles') === '1'
        } catch {
          return false
        }
      })()
      const tableFileUploads: Array<{ file: File; metadata: any }> = []
      for (const panel of attachTableFiles ? panels : []) {
        for (const field of panel.fields || []) {
          const type = resolveRuntimeFieldType(field)
          if (type !== 'TABLE' && type !== 'DYNAMIC_TABLE') continue
          const rows = staged.formModel[field.id]
          const columns: any[] = field.settings?.specific?.tableColumns || []
          const fileColumns = columns.filter(
            (c) => c?.id && isFileColumnType(c.type),
          )
          if (!Array.isArray(rows) || fileColumns.length === 0) continue
          for (const row of rows) {
            for (const col of fileColumns) {
              for (const cellFile of toFileList(row?.[col.id])) {
                if (!(cellFile.rawFile instanceof File)) continue
                tableFileUploads.push({
                  file: cellFile.rawFile,
                  metadata: fillRepoMetadataFromTableRow(
                    buildRepoMetadata(
                      repositoryFields,
                      panels,
                      staged.formModel,
                      cellFile.fileName,
                    ),
                    columns,
                    row,
                  ),
                })
              }
            }
          }
        }
      }
      if (tableFileUploads.length > 0) {
        const targetRepositoryId = repositoryId
        if (!instanceId || !targetRepositoryId) {
          commentError =
            'Request was created, but the table file(s) could not be attached.'
        } else {
          for (const upload of tableFileUploads) {
            const attached = await uploadInstanceAttachment(
              String(workflow.id),
              instanceId,
              targetRepositoryId,
              upload.file,
              upload.metadata,
            )
            console.log('[table file attach]', upload.file.name, attached)
            if (attached.error) {
              commentError = `Request was created, but ${upload.file.name} could not be attached.`
              break
            }
          }
        }
      }
      if (pendingComments.length > 0) {
        if (!instanceId) {
          commentError =
            'Request was created, but the comments could not be attached.'
        } else {
          for (const text of pendingComments) {
            const posted = await workflowsApiV6.addInstanceComment(
              String(workflow.id),
              instanceId,
              { comments: text, showTo: 2 },
            )
            if (posted.error) {
              commentError = posted.error
              break
            }
          }
        }
      }

      return { commentError, data: resData, success: true }
    } catch (e: unknown) {
      const message =
        e instanceof Error ? e.message : 'Failed to start the workflow.'
      setSubmitError(message)
      return { draft: snapshot, error: message, success: false }
    } finally {
      // The button never stays loading, whatever happened above.
      setIsSubmitting(false)
    }
  }

  /** Puts a failed Submit's values and stored files back on the screen. */
  const restoreDraft = (draft: {
    attachments: object[]
    comments: LocalComment[]
    model: Record<string, unknown>
  }) => {
    setFormModel((prev) => ({ ...prev, ...draft.model }))
    setAttachments(draft.attachments as AttachmentEntry[])
    setComments(draft.comments)
  }

  return {
    addAttachment,
    addComment,
    applyOcrFieldList,
    attachments,
    cancelPendingUpload,
    checkFormBeforeLeaving,
    commentDraft,
    comments,
    confirmUpload,
    form,
    formLayout,
    formModel,
    formRules,
    hasAttemptedSubmit,
    hasUploadedFile,
    isExtractingOcr,
    isLoadingForm,
    isSubmitting,
    isUploadingAttachment,
    loadError,
    missingMandatoryFieldIds,
    missingRepoMandatoryFieldIds,
    needsManualUpload,
    panels,
    removeAttachment,
    repoFieldDescriptors,
    repoFieldHints,
    restoreDraft,
    submit,
    submitAttempt,
    submitError,
    uploadedFiles,
    setCommentDraft,
    setFieldValue,
  }
}

/**
 * Visible, editable fields whose value is filled but not valid (email, phone,
 * number range, length, pattern, ...): the same messages the form shows under
 * each field. Empty required fields are reported by the mandatory check, and
 * tables by getTableFieldErrors, so both are left out here.
 */
export function getInvalidFormatFields(
  panels: any[],
  formModel: Record<string, any>,
  formRules?: any[],
): Array<{ error: string; id: string; label: string }> {
  const { errors, missingFields } = validateFormModel(panels, formModel, {
    formRules,
  })
  const missing = new Set(missingFields.map((m) => String(m.id)))
  const out: Array<{ error: string; id: string; label: string }> = []
  for (const panel of panels) {
    for (const field of panel?.fields || []) {
      const id = String(field?.id ?? '')
      const type = String(field?.type || '').toUpperCase()
      if (!id || missing.has(id) || !errors[id]) continue
      if (type === 'TABLE' || type === 'DYNAMIC_TABLE') continue
      out.push({ error: errors[id], id, label: field.label || id })
    }
  }
  return out
}
