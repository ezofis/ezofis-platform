import { useLingui } from '@lingui/react/macro'
import { useQueryClient } from '@tanstack/react-query'
import { useNavigate, useParams } from '@tanstack/react-router'
import { useEdges, useNodes, useReactFlow } from '@xyflow/react'
import { useEffect, useRef, useState } from 'react'
import connectorApi from '@/api/connector'
import { getConnectionQueryOptions } from '@/api/connectorQueries'
import emailIngestApi from '@/api/emailIngest'
import {
  disconnectEmailIntakeMailbox,
  listEmailIntakeMailboxes,
} from '@/api/v6/emailIntake'
import workflowsApiV6 from '@/api/v6/workflows'
import { getWorkflowQueryOptions } from '@/api/workflow/queries'
import Badge from '@/components/base/Badge'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import Modal from '@/components/base/Modal'
import showToast from '@/components/base/toast/showToast'
import AiBrandIcon from '@/components/common/AiBrandIcon'
import { useFormStore } from '@/pages/form-builder/store/formStore'
import {
  getSettingsReturnPath,
  openSettingsPage,
} from '@/pages/settings/helpers/settingsNavigation'
import useTemplateStudioStore, {
  editorLocation,
} from '@/pages/staff/templates/useTemplateStudioStore'
import {
  CREATE_FOLDER_EVENT,
  saveFolderRoundTrip,
} from '@/pages/workflows/utils/folderRoundTrip'
import {
  CREATE_FORM_EVENT,
  saveFormRoundTrip,
} from '@/pages/workflows/utils/formRoundTrip'
import cn from '@/utils/cn'
import useAskAiStore from '../../stores/useAskAiStore'
import useBuildWithCodeStore from '../../stores/useBuildWithCodeStore'
import useWorkflowStore from '../../stores/useWorkflowStore'
import { ASK_AI_ENABLED } from '../../utils/askAi'
import { BUILD_WITH_CODE_ENABLED } from '../../utils/buildWithCode'
import { validateBusinessHours } from '../../utils/businessHours'
import { validateDataSync } from '../../utils/dataIntegrationMapping'
import { exportWorkflow } from '../../utils/exportWorkflow'
import { isDisconnectedConnection } from '../../utils/isDisconnectedConnection'
import { linkWorkflowMailbox } from '../../utils/linkWorkflowMailbox'
import { getNodeToolType, NODE_TOOL_TYPE } from '../../utils/nodeToolTypes'
import { diffSlaSettings, getWorkflowSlaError } from '../../utils/slaSettings'
import { countStepIssues } from '../../utils/stepIssues'
import { emailStepRemoved } from '../../utils/switchStepType'
import {
  getAgentNodeErrors,
  isFilledValue,
  validateWorkflowSettings,
} from '../../utils/validateWorkflowSettings'
import {
  getWorkflowConnectorErrors,
  getWorkflowInitiatorErrors,
} from '../../utils/workflowConnector'
import {
  hasUnsavedWorkflowChanges,
  workflowSnapshot,
} from '../../utils/workflowSnapshot'
import LeaveWorkflowDialog from './LeaveWorkflowDialog'

// Off: it only animates the path across the steps, it runs nothing.
const TEST_RUN_ENABLED: boolean = false

const BuilderHeader = () => {
  const navigate = useNavigate()
  const { workflowId } = useParams({ strict: false }) as any
  const { getEdges, getNodes } = useReactFlow()
  const queryClient = useQueryClient()
  const { workflowDescription, workflowName, workflowStatus } =
    useWorkflowStore((state) => state)
  const [isSaving, setIsSaving] = useState(false)
  const [leaveOpen, setLeaveOpen] = useState(false)
  // Staff console › Templates: the builder is open to make a template, so Publish becomes Save template.
  const templateDraft = useTemplateStudioStore((s) => s.draft)
  const makingTemplate = templateDraft?.module === 'workflows'
  const savedIdRef = useRef<null | string>(null)
  const { t } = useLingui()
  const hasChanges = useHasUnsavedChanges()

  // Where the back arrow goes (the settings page the builder was opened from, else the workflow list).
  const goBack = () => {
    const draft = useTemplateStudioStore.getState().draft
    // Leaving a template being made: back to its page, the card as it was typed.
    if (draft) return navigate(editorLocation(draft) as never)
    return navigate({
      to: getSettingsReturnPath('workflow-configuration') ?? '/workflows',
    })
  }

  // Ask before leaving only when the workflow changed since it was opened or last saved (a new one: since it was created).
  const isNewWorkflow = workflowId === 'new'

  // Load the workflow's connected mailboxes while the builder opens, so its Gmail / Outlook node lists them at once.
  useEffect(() => {
    if (!workflowId || workflowId === 'new') return
    const id = String(workflowId)
    void queryClient.prefetchQuery({
      queryKey: ['email-intake', 'mailboxes', id],
      staleTime: 30 * 1000,
      queryFn: () => listEmailIntakeMailboxes(id),
    })
  }, [queryClient, workflowId])
  /** Hands the design to the template page, which stores it on Save. Nothing is saved as a workflow here. */
  const handleSaveTemplate = () => {
    if (!templateDraft) return
    const nodes = getNodes()
    if (nodes.length === 0) {
      showToast({
        message: t`Add at least one step before saving the template.`,
        variant: 'error',
      })
      return
    }
    try {
      const json = exportWorkflow(nodes, getEdges())
      if (!json.settings) (json as any).settings = {}
      if (!json.settings.publish) (json.settings as any).publish = {}
      json.settings.publish.publishOption = 'DRAFT'
      useTemplateStudioStore
        .getState()
        .setPending({ json, sourceId: 'workflow-builder' })
      void navigate(editorLocation(templateDraft) as never)
    } catch {
      showToast({
        message: t`The design could not be read. Try again.`,
        variant: 'error',
      })
    }
  }

  const handleBack = () => {
    if (hasUnsavedWorkflowChanges(getNodes(), getEdges())) setLeaveOpen(true)
    else goBack()
  }

  /** Saves the workflow; true when it was saved. `leaveAfterSave`: go back instead of opening the new workflow's page. */
  const handleSave = async (
    targetStatus?: 'draft' | 'published',
    options: {
      keepOpen?: boolean
      leaveAfterSave?: boolean
      /** Called with the saved id instead of opening the new workflow's page. */
      onSaved?: (id: string) => void
    } = {},
  ): Promise<boolean> => {
    if (!workflowId) {
      showToast({
        message: "We couldn't save your changes. Please try again.",
        variant: 'error',
      })
      return false
    }

    const state = useWorkflowStore.getState()
    const currentStatus = targetStatus || state.workflowStatus
    const validation = validateWorkflowSettings({
      folder: state.folder,
      form: state.form,
      initiateUsing: state.initiateUsing,
      multiForm: state.multiForm,
      status: currentStatus,
      workflowName: state.workflowName,
    })

    if (!validation.isValid) {
      state.setSettingsValidationErrors(validation.errors)
      state.openSettings()
      showToast({
        message:
          validation.firstError ||
          'Please fill in all required workflow settings.',
        toastTitle: 'Required Fields',
        variant: 'default',
      })
      return false
    }

    state.setSettingsValidationErrors(null)

    // Each block's Data Integration must be complete before it is saved.
    const syncErrors = getNodes().flatMap((node) => {
      const label = String((node.data as any)?.label || 'Step')
      return validateDataSync((node.data as any)?.endSync).map(
        (message) => `${label}: ${message}`,
      )
    })
    if (syncErrors.length > 0) {
      showToast({
        message: syncErrors[0],
        toastTitle: 'Data Integration',
        variant: 'default',
      })
      return false
    }

    // Business hours (workflow settings) must be a valid schedule.
    const hoursError = Object.values(
      validateBusinessHours(state.businessHours),
    )[0]
    if (hoursError) {
      state.openSettings()
      showToast({
        message: `Business Hours: ${hoursError}`,
        toastTitle: 'SLA',
        variant: 'default',
      })
      return false
    }

    // Workflow and block SLAs must be complete; open where the problem is.
    const slaError = getWorkflowSlaError(getNodes() as any, state.slaSettings)
    if (slaError) {
      const target = slaError.nodeId
        ? getNodes().find((n) => n.id === slaError.nodeId)
        : null
      if (target) state.selectNode(target)
      else state.openSettings()
      useWorkflowStore.getState().setShowSlaErrors(true)
      showToast({
        message: slaError.message,
        toastTitle: 'SLA',
        variant: 'default',
      })
      return false
    }

    const isPublished = String(currentStatus).toLowerCase() === 'published'

    // The API cannot run Data sync steps yet, so they stay in drafts.
    if (
      isPublished &&
      getNodes().some(
        (n) => getNodeToolType(n.data) === NODE_TOOL_TYPE.DATA_SYNC,
      )
    ) {
      showToast({
        message:
          'Data sync steps are a preview and cannot run yet. Save as a draft, or move the sync into the step before it (Update data).',
        toastTitle: 'Data sync',
        variant: 'default',
      })
      return false
    }

    // Published Agent steps must name an agent and route every outcome.
    if (isPublished) {
      const agentErrors = getAgentNodeErrors(getNodes(), getEdges())
      if (agentErrors.length > 0) {
        showToast({
          message: agentErrors[0],
          toastTitle: 'Agent step',
          variant: 'default',
        })
        return false
      }
    }

    // Published Workflow Connector / Initiator steps must point at another
    // workflow.
    if (isPublished) {
      const selfId = workflowId === 'new' ? state.workflowId : workflowId
      const connectorErrors = getWorkflowConnectorErrors(getNodes(), selfId)
      const initiatorErrors = getWorkflowInitiatorErrors(getNodes(), selfId)
      if (connectorErrors.length > 0 || initiatorErrors.length > 0) {
        showToast({
          message: connectorErrors[0] ?? initiatorErrors[0],
          toastTitle: connectorErrors.length
            ? 'Workflow Connector'
            : 'Workflow Initiator',
          variant: 'default',
        })
        return false
      }
    }

    // Put back if the save fails, so the header doesn't show a status that wasn't saved.
    const previousStatus = state.workflowStatus
    state.setWorkflowStatus(isPublished ? 'published' : 'draft')

    setIsSaving(true)
    try {
      const exportedJson = exportWorkflow(getNodes(), getEdges())

      if (!exportedJson.settings) (exportedJson as any).settings = {}
      if (!exportedJson.settings.publish)
        (exportedJson.settings as any).publish = {}
      exportedJson.settings.publish.publishOption = isPublished
        ? 'PUBLISHED'
        : 'DRAFT'

      const payload = {
        description: workflowDescription || '',
        name: workflowName,
        status: isPublished ? 'PUBLISHED' : 'DRAFT',
        workflowJson: exportedJson,
      }

      console.log(
        '📌 [Workflow Builder] Saving Workflow JSON Payload:',
        JSON.stringify(payload, null, 2),
      )
      console.log(
        '📌 [Workflow Builder] Raw Workflow JSON object:',
        exportedJson,
      )

      let response
      if (workflowId === 'new') {
        response = await workflowsApiV6.createWorkflow(payload)
      } else {
        response = await workflowsApiV6.updateWorkflow(
          String(workflowId),
          payload,
        )
      }

      const { data, error } = response

      if (error) {
        // The V6 API returns `{ error }` (e.g. SLA validation messages).
        const errorText =
          typeof error === 'object' && error !== null
            ? String((error as any).error ?? JSON.stringify(error))
            : error
        useWorkflowStore.getState().setWorkflowStatus(previousStatus)
        showToast({
          message: `Failed to ${isPublished ? 'publish' : 'save'} workflow: ${errorText}`,
          variant: 'error',
        })
        return false
      } else {
        useWorkflowStore
          .getState()
          .setWorkflowStatus(isPublished ? 'published' : 'draft')
        showToast({
          message: isPublished
            ? 'Workflow published successfully'
            : 'Workflow saved successfully',
          variant: 'success',
        })
        const newId =
          data?.workflowId ||
          data?.id ||
          (typeof data === 'string' ? data : null)
        const finalWorkflowId = String(newId || workflowId)

        // Re-read the saved workflow and confirm every SLA came back as sent.
        if (finalWorkflowId && finalWorkflowId !== 'new') {
          void workflowsApiV6
            .getWorkflowById(finalWorkflowId)
            .then(({ data: saved }) => {
              const raw = (saved as any)?.workflowJson
              if (!raw) return
              const savedJson = typeof raw === 'string' ? JSON.parse(raw) : raw
              const mismatched = diffSlaSettings(exportedJson, savedJson)
              if (mismatched.length > 0) {
                console.warn('SLA settings not persisted as sent:', mismatched)
                showToast({
                  message:
                    'The workflow saved, but some SLA settings did not persist. Reopen the workflow to check them.',
                  toastTitle: 'SLA',
                  variant: 'error',
                })
              }
            })
            .catch((err) => console.warn('SLA verification failed:', err))
        }

        // The Gmail / Outlook trigger's mailbox reads mail: link it as an Email intake mailbox (as "Add mailbox"
        // does), so it shows under Connected mailboxes. A node with no mailbox uses the account's connected one (the
        // AP setup's), unless the user disconnected it there. A workflow that already has a mailbox keeps it; a non-AP
        // workflow that already reads Gmail the older way keeps that link, refreshed as before.
        if (finalWorkflowId && finalWorkflowId !== 'new') {
          const nodes = getNodes()
          const mailNode = nodes.find((n) => {
            const toolType = getNodeToolType(n.data)
            return (
              toolType === NODE_TOOL_TYPE.GMAIL ||
              toolType === NODE_TOOL_TYPE.OUTLOOK
            )
          })
          // The Email step was switched to another type: stop watching its mailboxes, or new emails would still
          // start requests with no Email step on the canvas. Choosing Email again before saving keeps them.
          if (!mailNode && emailStepRemoved.has(finalWorkflowId)) {
            void (async () => {
              const mailboxes = await listEmailIntakeMailboxes(finalWorkflowId)
              await Promise.all(
                mailboxes.map((mailbox) =>
                  disconnectEmailIntakeMailbox(mailbox.id),
                ),
              )
              emailStepRemoved.delete(finalWorkflowId)
              await queryClient.invalidateQueries({
                queryKey: ['email-intake', 'mailboxes', finalWorkflowId],
              })
            })().catch((err) => {
              console.warn('Failed to stop watching the mailboxes:', err)
              showToast({
                message: t`The mailboxes are still being watched. Save again to stop them.`,
                variant: 'error',
              })
            })
          }
          if (mailNode) {
            const isGmail =
              getNodeToolType(mailNode.data) === NODE_TOOL_TYPE.GMAIL
            const isApWorkflow = nodes.some(
              (n) => getNodeToolType(n.data) === NODE_TOOL_TYPE.AP_AGENT,
            )
            const nodeConnectorId = String(
              mailNode.data?.connectorId || mailNode.data?.connection || '',
            )
            const disconnected =
              !nodeConnectorId && Boolean(mailNode.data?.connectionDefaulted)
            void (async () => {
              let connectorId = nodeConnectorId
              // The Email step takes Gmail or Microsoft 365: try the step's own type first, then the other.
              let usesGmail = isGmail
              if (!connectorId && !disconnected) {
                for (const gmail of [isGmail, !isGmail]) {
                  const connections = await queryClient.fetchQuery(
                    getConnectionQueryOptions(gmail ? 'gmail' : 'outlook'),
                  )
                  const first = (
                    Array.isArray(connections)
                      ? (connections as { id?: number | string | null }[])
                      : []
                  ).find(
                    (item) =>
                      item?.id != null && !isDisconnectedConnection(item),
                  )
                  if (!first) continue
                  connectorId = String(first.id)
                  usesGmail = gmail
                  break
                }
              }
              if (!connectorId) return
              const result = await linkWorkflowMailbox({
                connectorId,
                isApWorkflow,
                workflowId: finalWorkflowId,
              })
              if (result !== 'older' || !usesGmail) return
              await connectorApi.enableGmailPush(connectorId)
              await emailIngestApi.syncMailboxForWorkflow({
                connectorId,
                isEnabled: true,
                masterSource: 'InternalForm',
                pollIntervalMinutes: 0,
                workflowId: finalWorkflowId,
              })
            })().catch((err) =>
              console.warn('Failed to link the workflow mailbox:', err),
            )
          }
        }

        // What was just saved is the new starting point for "unsaved changes".
        useWorkflowStore
          .getState()
          .setSavedSnapshot(workflowSnapshot(getNodes(), getEdges()))

        savedIdRef.current = finalWorkflowId
        if (options.onSaved) {
          options.onSaved(finalWorkflowId)
        } else if (options.keepOpen) {
          // Stay here: the caller carries on with the saved item.
        } else if (options.leaveAfterSave) {
          goBack()
        } else if (workflowId === 'new' && newId) {
          navigate({
            params: { workflowId: String(newId) },
            to: '/workflow-builder/$workflowId',
          })
        }
        return true
      }
    } catch (error: any) {
      console.error('Save failed:', error)
      useWorkflowStore.getState().setWorkflowStatus(previousStatus)
      showToast({
        message: `Failed to save workflow: ${error.message || error}`,
        variant: 'error',
      })
      return false
    } finally {
      setIsSaving(false)
    }
  }

  // Drop the cached copy before leaving, so coming back loads once. A second load
  // from the server would wipe the folder or form picked on return.
  const forgetCachedWorkflow = (id: string) =>
    queryClient.removeQueries({
      exact: true,
      queryKey: getWorkflowQueryOptions(id).queryKey,
    })

  // Workflow settings asked for a new folder: keep the work as saved, then create it.
  const createFolderRef = useRef<() => void>(() => {})
  createFolderRef.current = () =>
    void handleSave(undefined, {
      onSaved: (id) => {
        saveFolderRoundTrip({ workflowId: id })
        forgetCachedWorkflow(id)
        openSettingsPage('folder-configuration')
      },
    })
  useEffect(() => {
    const listener = () => createFolderRef.current()
    window.addEventListener(CREATE_FOLDER_EVENT, listener)
    return () => window.removeEventListener(CREATE_FOLDER_EVENT, listener)
  }, [])

  // Same trip for a new form: the form builder brings the person back once it is published.
  const createFormRef = useRef<() => void>(() => {})
  createFormRef.current = () =>
    void handleSave(undefined, {
      onSaved: (id) => {
        saveFormRoundTrip({ workflowId: id })
        forgetCachedWorkflow(id)
        useFormStore.getState().resetForm()
        // A workflow can only use a published form, so Save publishes this one.
        useFormStore.getState().setPublishStatus('PUBLISHED')
        void navigate({ to: '/form-builder' })
      },
    })
  useEffect(() => {
    const listener = () => createFormRef.current()
    window.addEventListener(CREATE_FORM_EVENT, listener)
    return () => window.removeEventListener(CREATE_FORM_EVENT, listener)
  }, [])

  const isPublished = String(workflowStatus).toLowerCase() === 'published'
  const saveState = isNewWorkflow
    ? t`Not saved yet`
    : hasChanges
      ? t`Unsaved changes`
      : t`All changes saved`

  // Publishing with orange-bordered steps is allowed, but never by accident.
  const [unfinishedSteps, setUnfinishedSteps] = useState(0)
  const handlePublish = () => {
    const nodes = getNodes()
    const edges = getEdges()
    const hasFolder = isFilledValue(useWorkflowStore.getState().folder)
    const mailboxes = queryClient.getQueryData<unknown[]>([
      'email-intake',
      'mailboxes',
      String(workflowId),
    ])
    const hasMailbox = mailboxes ? mailboxes.length > 0 : undefined
    const count = nodes.filter(
      (node) =>
        countStepIssues(node, nodes, edges, { hasFolder, hasMailbox }) > 0,
    ).length
    if (count > 0) setUnfinishedSteps(count)
    else void handleSave('published')
  }

  return (
    <header className='flex h-16 shrink-0 items-center gap-3 border-b border-gray-3 bg-surface px-5'>
      <IconButton
        ariaLabel={t`Back to workflows`}
        color='gray'
        icon='lucide:chevron-left'
        size='lg'
        tooltip={t`Back to workflows`}
        variant='ghost'
        onClick={handleBack}
      />
      <span className='h-7 w-px shrink-0 bg-gray-3' aria-hidden />
      <div className='flex min-w-0 flex-1 flex-col gap-0.5'>
        <div className='flex min-w-0 items-center gap-2.5'>
          <h1
            className='truncate font-poppins text-16 font-semibold text-gray-13'
            title={workflowName}
          >
            {workflowName}
          </h1>
          <Badge
            className='h-5 shrink-0 rounded-full px-2 text-11 font-semibold'
            color={isPublished ? 'green' : 'gray'}
            label={isPublished ? t`Published` : t`Draft`}
          />
        </div>
        <span className='flex min-w-0 items-center gap-1.5 text-12 text-gray-10'>
          <span className='truncate'>
            {workflowDescription || t`No description`}
          </span>
          <span aria-hidden>·</span>
          <span
            className={cn(
              'flex shrink-0 items-center gap-1',
              hasChanges && !isNewWorkflow && 'text-orange-11',
            )}
          >
            <span
              className={cn(
                'size-1.5 rounded-full',
                isNewWorkflow || hasChanges ? 'bg-orange-9' : 'bg-green-9',
              )}
            />
            {saveState}
          </span>
        </span>
      </div>

      <div className='flex shrink-0 items-center gap-2'>
        {ASK_AI_ENABLED && <AskAiButton />}
        {BUILD_WITH_CODE_ENABLED && <BuildWithCodeButton />}
        <IconButton
          ariaLabel={t`Workflow settings`}
          color='gray'
          icon='lucide:settings'
          size='md'
          tooltip={t`Workflow settings`}
          variant='outline'
          onClick={() => useWorkflowStore.getState().openSettings()}
        />
        {TEST_RUN_ENABLED && (
          <Button
            color='gray'
            disabled={isPublished}
            icon='lucide:play'
            label={t`Test run`}
            variant='outline'
            onClick={() => useWorkflowStore.getState().startTestRun()}
          />
        )}
        {!makingTemplate && (
          <Button
            className='cursor-pointer font-medium'
            color={isPublished ? 'primary' : 'gray'}
            disabled={isSaving}
            icon='lucide:save'
            label={isPublished ? t`Save` : t`Save draft`}
            loading={isSaving}
            variant={isPublished ? 'solid' : 'outline'}
            onClick={() => handleSave()}
          />
        )}
        {makingTemplate ? (
          <Button
            className='cursor-pointer font-medium'
            disabled={isSaving}
            icon='lucide:layout-template'
            label={t`Save template`}
            onClick={handleSaveTemplate}
          />
        ) : (
          !isPublished && (
            <Button
              className='cursor-pointer font-medium'
              disabled={isSaving}
              icon='lucide:rocket'
              label={t`Publish`}
              onClick={handlePublish}
            />
          )
        )}
      </div>
      <Modal
        opened={unfinishedSteps > 0}
        width={480}
        onClose={() => setUnfinishedSteps(0)}
      >
        <div className='flex flex-col gap-4 p-5'>
          <h3 className='text-15 font-semibold text-gray-13'>
            {t`Publish with unfinished steps?`}
          </h3>
          <p className='text-13 text-gray-12'>
            {t`Steps with things to finish: ${unfinishedSteps}. They have an orange border and may not work as expected.`}
          </p>
          <div className='flex justify-end gap-2'>
            <Button
              label={t`Keep editing`}
              variant='outline'
              onClick={() => setUnfinishedSteps(0)}
            />
            <Button
              label={t`Publish anyway`}
              onClick={() => {
                setUnfinishedSteps(0)
                void handleSave('published')
              }}
            />
          </div>
        </div>
      </Modal>
      <LeaveWorkflowDialog
        isNew={isNewWorkflow}
        opened={leaveOpen}
        saving={isSaving}
        workflowName={workflowName}
        onKeepEditing={() => setLeaveOpen(false)}
        onLeave={() => {
          setLeaveOpen(false)
          goBack()
        }}
        onSaveAndLeave={async () => {
          const saved = await handleSave(undefined, { leaveAfterSave: true })
          // Not saved (a required setting is missing, or the save failed): close the question so the settings / message can be seen.
          if (!saved) setLeaveOpen(false)
        }}
      />
    </header>
  )
}

/** Whether the canvas differs from the last save, rechecked shortly after edits stop. */
function useHasUnsavedChanges() {
  const nodes = useNodes()
  const edges = useEdges()
  const savedSnapshot = useWorkflowStore((state) => state.savedSnapshot)
  const workflowName = useWorkflowStore((state) => state.workflowName)
  const workflowDescription = useWorkflowStore(
    (state) => state.workflowDescription,
  )
  const [hasChanges, setHasChanges] = useState(false)
  useEffect(() => {
    const timer = setTimeout(
      () => setHasChanges(hasUnsavedWorkflowChanges(nodes, edges)),
      400,
    )
    return () => clearTimeout(timer)
  }, [nodes, edges, savedSnapshot, workflowName, workflowDescription])
  return hasChanges
}

BuilderHeader.displayName = 'BuilderHeader'
export default BuilderHeader

/** Opens the Ask AI bar at the bottom of the canvas. */
function AskAiButton() {
  const { t } = useLingui()
  const isOpen = useAskAiStore((s) => s.isOpen)
  const toggle = useAskAiStore((s) => s.toggle)
  return (
    <button
      aria-label={t`Ask AI`}
      aria-pressed={isOpen}
      title={t`Ask EZOFIS AI about this workflow`}
      type='button'
      className={cn(
        'flex size-8 items-center justify-center rounded-md border transition-colors duration-150 active:scale-[0.95]',
        // Purple AI icon in a light purple square; a stronger border shows it is open.
        isOpen
          ? 'border-wf-brand bg-wf-brand-tint'
          : 'border-wf-brand/30 bg-wf-brand-tint hover:border-wf-brand/60',
      )}
      onClick={toggle}
    >
      <AiBrandIcon className='size-4' variant='outline-purple' />
    </button>
  )
}

/** Opens the "Build with code" (MCP) guide on the right. */
function BuildWithCodeButton() {
  const { t } = useLingui()
  const isOpen = useBuildWithCodeStore((s) => s.isOpen)
  const toggle = useBuildWithCodeStore((s) => s.toggle)
  return (
    <IconButton
      aria-pressed={isOpen}
      ariaLabel={t`Build with code`}
      color={isOpen ? 'primary' : 'gray'}
      icon='lucide:code-xml'
      size='md'
      tooltip={t`Build with code`}
      variant={isOpen ? 'subtle' : 'outline'}
      onClick={toggle}
    />
  )
}
