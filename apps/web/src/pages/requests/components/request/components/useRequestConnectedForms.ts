import { useCallback, useEffect, useState } from 'react'
import formApi from '@/api/form/form'
import {
  getRequestForms,
  type RequestFormItem,
  saveRequestForms,
} from '@/api/v6/requestForms'
import { applyCalculatedFields } from '@/pages/form-builder/helpers/formula'
import {
  sameFormId,
  stageFieldSettingsFor,
} from '@/pages/workflows/utils/multiForm'
import authUserStore from '@/stores/authUserStore'
import {
  getStageEditableFieldIds,
  getStageHiddenFieldIds,
  getStageReadOnlyFieldIds,
} from '../../../utils/stageFormAccess'
import { buildStartWorkflowPayload } from '../../workflow-request/utils/buildStartWorkflowPayload'
import {
  ensureNormalizedRuntimeFormJson,
  getDependentChildFieldIds,
  getMissingMandatoryFieldsList,
  hydrateFormModel,
  type MissingMandatoryField,
} from '../../workflow-request/utils/fieldRendering'
import {
  type FormRuntimeLayout,
  resolveFormLayout,
} from '../../workflow-request/utils/formLayout'

/** A connected form of an open request, as the current stage may see it. */
export interface RequestConnectedForm extends RequestFormItem {
  dirty: boolean
  layout: FormRuntimeLayout
  model: Record<string, any>
  name: string
  panels: any[]
  rules: any[]
}

const hasAnyValue = (data: Record<string, any>) =>
  Object.values(data).some(
    (v) =>
      v !== undefined &&
      v !== null &&
      v !== '' &&
      !(Array.isArray(v) && v.length === 0),
  )

/**
 * Multi-form requests in the request view: loads the forms the current stage may see, keeps
 * the edits to the other forms (the first form stays in the request's own form model), checks
 * the ones the stage must complete, and saves them before an action.
 */
export const useRequestConnectedForms = ({
  firstFormId,
  instanceId,
  workflowId,
}: {
  firstFormId: unknown
  instanceId: unknown
  workflowId: unknown
}) => {
  const wfId = workflowId ? String(workflowId) : ''
  const instId = instanceId ? String(instanceId) : ''
  const [enabled, setEnabled] = useState(false)
  const [forms, setForms] = useState<RequestConnectedForm[]>([])
  const [activeFormId, setActiveFormId] = useState('')
  const [attempted, setAttempted] = useState(false)

  const load = useCallback(async () => {
    if (!wfId || !instId) {
      setEnabled(false)
      setForms([])
      return
    }
    const { data } = await getRequestForms(wfId, instId)
    if (!data?.enabled) {
      setEnabled(false)
      setForms([])
      return
    }
    const definitions = await Promise.all(
      data.forms.map((f) => formApi.getFormDataById(String(f.formId))),
    )
    const next = data.forms.map((item, index): RequestConnectedForm => {
      const record = definitions[index]?.data
      const raw = record?._json ?? record?.formJson ?? record
      const normalized = ensureNormalizedRuntimeFormJson(raw || {})
      return {
        ...item,
        dirty: false,
        layout: resolveFormLayout(raw),
        model: hydrateFormModel(normalized.panels, item.values || {}, {
          formRules: normalized.rules,
        }),
        name: String(record?.name || record?.formName || ''),
        panels: normalized.panels || [],
        rules: normalized.rules || [],
      }
    })
    setEnabled(true)
    setForms(next)
    setAttempted(false)
  }, [wfId, instId])

  useEffect(() => {
    void load()
  }, [load])

  const isFirst = (formId: string) => sameFormId(formId, firstFormId)
  const tabIds = forms.map((f) => f.formId)
  const active =
    tabIds.find((id) => sameFormId(id, activeFormId)) ?? tabIds[0] ?? ''

  const setFieldValue = (formId: string, fieldId: string, value: any) =>
    setForms((list) =>
      list.map((form) => {
        if (!sameFormId(form.formId, formId) || form.access !== 'EDIT')
          return form
        const model = { ...form.model, [fieldId]: value }
        for (const childId of getDependentChildFieldIds(fieldId, form.panels))
          delete model[childId]
        return {
          ...form,
          dirty: true,
          model: applyCalculatedFields(form.panels, model, form.rules),
        }
      }),
    )

  /**
   * The stage's field settings for one of the other forms (Security → Field settings for): fields
   * hidden, read-only or opened for editing for this user, and the stage's mandatory fields.
   */
  const fieldAccessFor = (
    form: RequestConnectedForm,
    stageSettings: Record<string, any> | undefined,
  ) => {
    const settings = stageFieldSettingsFor(stageSettings, form.formId, false)
    const userId = String(authUserStore.getState().session?.id || '')
    const ids = form.panels.flatMap((p: any) =>
      (p?.fields || []).map((f: any) => String(f.id)),
    )
    return {
      editable: getStageEditableFieldIds(settings, userId),
      hidden: getStageHiddenFieldIds(settings, ids, userId),
      mandatory: Array.isArray(settings.mandatoryFields)
        ? settings.mandatoryFields.map((id: unknown) => String(id))
        : [],
      readOnly: getStageReadOnlyFieldIds(settings, ids, userId),
    }
  }

  /** The first other form this stage must complete that still has an empty required field. */
  const firstMissing = (
    stageSettings?: Record<string, any>,
  ): null | {
    field: MissingMandatoryField
    form: RequestConnectedForm
  } => {
    for (const form of forms) {
      if (isFirst(form.formId) || form.access !== 'EDIT') continue
      const data =
        buildStartWorkflowPayload(form.panels, form.model).formData ?? {}
      if (!form.mustComplete && !form.filled && !hasAnyValue(data)) continue
      const access = fieldAccessFor(form, stageSettings)
      // Form settings first: required fields this user can see and edit here.
      const missing = getMissingMandatoryFieldsList(
        [],
        form.panels,
        form.model,
        {
          formRules: form.rules,
        },
      ).filter((f) => !access.hidden?.has(f.id) && !access.readOnly?.has(f.id))
      if (missing.length > 0) return { field: missing[0], form }
      // Then the stage's mandatory fields for this form.
      for (const id of access.mandatory) {
        if (access.hidden?.has(id) || hasAnyValue({ v: form.model[id] }))
          continue
        const field = form.panels
          .flatMap((p: any) => p?.fields || [])
          .find((f: any) => String(f.id) === id)
        if (field)
          return {
            field: { id, label: String(field.label || 'Required field') },
            form,
          }
      }
    }
    return null
  }

  /**
   * Saves the forms this stage can edit. The first form still moves with the action as before;
   * its values (`firstFormData`) are saved here too, so "By forms filled" routing sees them.
   */
  const save = async (firstFormData?: Record<string, any>): Promise<string> => {
    if (!enabled) return ''
    const payload = forms
      .filter((f) =>
        f.access !== 'EDIT'
          ? false
          : isFirst(f.formId)
            ? Boolean(firstFormData)
            : f.dirty,
      )
      .map((f) => {
        const formData =
          isFirst(f.formId) && firstFormData
            ? firstFormData
            : (buildStartWorkflowPayload(f.panels, f.model).formData ?? {})
        return {
          filled: f.filled || hasAnyValue(formData),
          formData,
          formId: f.formId,
        }
      })
    if (payload.length === 0) return ''
    const { error } = await saveRequestForms(wfId, instId, payload)
    if (error) return error
    setForms((list) =>
      list.map((f) => {
        const saved = payload.find((p) => sameFormId(p.formId, f.formId))
        return saved ? { ...f, dirty: false, filled: saved.filled } : f
      }),
    )
    return ''
  }

  /** The first form's required fields block an action only when it is shown and filled (or must be). */
  const checksFirstForm = () => {
    if (!enabled) return true
    const first = forms.find((f) => isFirst(f.formId))
    return Boolean(
      first && first.access === 'EDIT' && (first.filled || first.mustComplete),
    )
  }

  return {
    active,
    attempted,
    checksFirstForm,
    enabled,
    fieldAccessFor,
    firstMissing,
    forms,
    isFirst,
    reload: load,
    save,
    setActiveFormId,
    setAttempted,
    setFieldValue,
  }
}

export type RequestConnectedFormsState = ReturnType<
  typeof useRequestConnectedForms
>
