import { Icon } from '@iconify/react'
import { useLingui } from '@lingui/react/macro'
import { useMemo, useState } from 'react'
import {
  type AgentVersionSummary,
  type InstanceAgentRun,
} from '@/api/v6/agentRuns'
import Button from '@/components/base/button/Button'
import useAgentBuilderStatus from '@/pages/requests/hooks/useAgentBuilderStatus'
import useAgentLive from '@/pages/requests/hooks/useAgentLive'
import useAgentRerun from '@/pages/requests/hooks/useAgentRerun'
import useAgentVersionSummary from '@/pages/requests/hooks/useAgentVersionSummary'
import type { AgentFormView } from './formView'
import type { RerunDoc } from './rerunDocuments'
import QualifyAgentResultView from '../generic-overview/QualifyAgentResultView'
import AgentActivityList from './AgentActivityList'
import AgentLegacyResult from './AgentLegacyResult'
import AgentQuoteForm from './AgentQuoteForm'
import AgentRerunDialog from './AgentRerunDialog'
import AgentResultLoading from './AgentResultLoading'
import {
  buildSections,
  canRetryAgentStep,
  isRunActive,
  type StatusMap,
} from './agentResultModel'
import AgentResultView from './AgentResultView'
import AgentRunDetailsDialog from './AgentRunDetailsDialog'
import DocumentPrepResultView from './DocumentPrepResultView'
import { legacyReplyForScreen } from './legacyReply'
import {
  qualifyRunToLegacyResult,
  resolveAgentScreen,
} from './legacyRunAdapters'

type Props = {
  activityId: string
  /** The Agent node's block (settings.agentNode.display.renderer picks the quote screen). */
  agentBlock?: { id: string; settings?: Record<string, unknown>; type: string }
  /** The ticket's current attachments, shown in the re-run dialog so the user sees what the run will use. */
  attachments?: RerunDoc[]
  /** Shown as a section inside another node's tab: that section already carries the name. */
  embedded?: boolean
  /** Form values and setters of the ticket: needed by the form-backed (quote) screen. */
  formView?: AgentFormView
  instanceId: number | string
  isLoading?: boolean
  /** The ticket is on this node right now. */
  nodeIsCurrent: boolean
  nodeName: string
  rawWorkflowData?: unknown
  requestData?: unknown
  run?: InstanceAgentRun
  /** This node's result is shown inside the step the ticket is on (display.showWithNext): the request waits there too, so Retry is offered. */
  shownWithCurrent?: boolean
  viewOnly?: boolean
  workflowId: number | string
  /** Opens the Attachments tab (so a document can be added before re-running). */
  onOpenAttachments?: () => void
  /** Switches the ticket to its form tab (editable tables are edited there). */
  onOpenForm?: () => void
}

/** Body of one generic Agent node's tab on the ticket. */
const AgentNodeTab = ({
  activityId,
  agentBlock,
  attachments,
  embedded,
  formView,
  instanceId,
  isLoading,
  nodeIsCurrent,
  nodeName,
  rawWorkflowData,
  requestData,
  run,
  shownWithCurrent,
  viewOnly,
  workflowId,
  onOpenAttachments,
  onOpenForm,
}: Props) => {
  const { t } = useLingui()
  const { can } = useAgentBuilderStatus()
  const env = run?.run
  const summaryQuery = useAgentVersionSummary(
    env?.agent,
    env?.agent_version,
    run?.versionId,
  )
  const summary = summaryQuery.data as AgentVersionSummary | null | undefined
  const schema = summary?.output_schema as Parameters<typeof buildSections>[0]
  const statusMap = (summary?.display as { status_map?: StatusMap } | undefined)
    ?.status_map
  const agentNode = agentBlock?.settings?.agentNode as
    undefined | { agentSlug?: string; display?: { renderer?: string } }
  // Every generic node is type AGENT: the agent that ran (run.agent) says which legacy screen fits.
  const screen = resolveAgentScreen(
    agentNode?.display?.renderer,
    env?.agent || agentNode?.agentSlug,
    env?.output,
  )
  const quoteScreen =
    screen === 'quote' && Boolean(formView) && Boolean(env?.output)
  const legacyResult = useMemo(() => {
    if (!env?.output) return null
    if (screen === 'qualify') return qualifyRunToLegacyResult(env.output)
    return null
  }, [env?.output, screen])
  // Tickets that ran the old built-in agents (before this workflow was switched to the generic flow) have
  // no Agent Builder run; their original result is still on the ticket as qualify/quoteAgentResponse.
  const legacyReply = useMemo(
    () => (env ? null : legacyReplyForScreen(requestData, screen)),
    [env, requestData, screen],
  )
  const [quoteTotal, setQuoteTotal] = useState<null | number>(null)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [dismissedAt, setDismissedAt] = useState(0)
  const canEdit = can('edit') && !viewOnly
  // The re-run is one synchronous request (10 to 300 s) run in the background of the page: the dialog closes at once, this tab and the node's
  // card show "Re-running", the earlier result stays until the new one replaces it.
  const rerun = useAgentRerun(workflowId, instanceId, activityId)
  // What the agent is doing right now, while it runs: the node is waiting for its first run, a run is stored as running, or a re-run is in flight.
  const working = (nodeIsCurrent && !env) || isRunActive(env) || rerun.running
  const { live } = useAgentLive(workflowId, instanceId, activityId, working)
  const banner =
    rerun.outcome && rerun.outcome.submittedAt > dismissedAt
      ? rerun.outcome
      : null

  // Retry on a failed step: the same re-run as the Re-run button, without the dialog, and the request moves on when it succeeds.
  const canRetry = canRetryAgentStep({
    canEdit,
    nodeIsCurrent: nodeIsCurrent || Boolean(shownWithCurrent),
    rerunning: rerun.running,
    run: env,
  })

  const onConfirm = (
    confirmMove: boolean,
    docs: { excludeDocIds: string[]; newDocIds: string[] },
  ) => {
    setConfirmOpen(false)
    rerun.start(confirmMove, docs)
  }

  if (isLoading && !env) {
    return <AgentResultLoading nodeName={nodeName} />
  }

  if (!env && nodeIsCurrent && live) {
    return (
      <div className='p-4' data-testid='agent-node-working'>
        <AgentActivityList
          name={nodeName}
          startedAt={live.startedAt}
          steps={live.steps}
        />
      </div>
    )
  }

  if (!env) {
    // Pre-conversion ticket: show the old built-in agent's original result instead of an empty tab.
    const showsLegacy = !nodeIsCurrent && Boolean(legacyReply)
    return (
      <div className='flex flex-col gap-3 p-4' data-testid='agent-node-empty'>
        {showsLegacy && legacyReply ? (
          <AgentLegacyResult nodeName={nodeName} reply={legacyReply} />
        ) : (
          <div
            className='flex items-center gap-2 text-13 text-gray-11'
            role='status'
          >
            {nodeIsCurrent || rerun.running ? (
              <>
                <Icon
                  className='size-4 animate-spin'
                  icon='lucide:loader-circle'
                  aria-hidden
                />
                {rerun.running
                  ? t`${nodeName} is running. The result appears here when it is ready.`
                  : t`${nodeName} is starting. The result appears here when it is ready.`}
              </>
            ) : (
              t`${nodeName} has not produced a result for this request.`
            )}
          </div>
        )}
        {rerun.running && live ? (
          <AgentActivityList
            name={nodeName}
            startedAt={live.startedAt}
            steps={live.steps}
          />
        ) : null}
        {canEdit && !working ? (
          <div>
            <Button
              color='gray'
              icon='lucide:play'
              label={showsLegacy ? t`Re-run` : t`Run`}
              size='sm'
              variant='outline'
              onClick={() => setConfirmOpen(true)}
            />
          </div>
        ) : null}
        <AgentRerunDialog
          attachments={attachments}
          firstRun={!showsLegacy}
          lastRunAt={run?.createdAt}
          nodeIsCurrent={nodeIsCurrent}
          nodeName={nodeName}
          opened={confirmOpen}
          onCancel={() => setConfirmOpen(false)}
          onConfirm={onConfirm}
          onOpenAttachments={onOpenAttachments}
        />
      </div>
    )
  }

  return (
    <div
      aria-busy={rerun.running}
      className='flex flex-col gap-3 p-1'
      data-testid='agent-node-tab'
    >
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <div className='flex min-w-0 items-baseline gap-3'>
          {embedded ? null : (
            <h2 className='text-15 font-semibold text-gray-13'>{nodeName}</h2>
          )}
          {quoteScreen && quoteTotal !== null ? (
            <span
              className='text-13 font-semibold text-gray-12 tabular-nums'
              data-testid='quote-total'
            >
              {t`Quote Total`}{' '}
              {quoteTotal.toLocaleString('en-CA', {
                currency: 'CAD',
                style: 'currency',
              })}
            </span>
          ) : null}
        </div>
        <div className='ml-auto flex flex-wrap items-center gap-2'>
          {run?.narrative && run.narrative.length > 0 ? (
            <Button
              color='gray'
              icon='lucide:list-checks'
              label={t`Run details`}
              size='sm'
              variant='outline'
              onClick={() => setDetailsOpen(true)}
            />
          ) : null}
          {canEdit && !quoteScreen ? (
            <Button
              color='gray'
              disabled={isRunActive(env) || rerun.running}
              icon='lucide:refresh-cw'
              label={rerun.running ? t`Running` : t`Re-run`}
              loading={rerun.running}
              size='sm'
              variant='outline'
              onClick={() => setConfirmOpen(true)}
            />
          ) : null}
        </div>
      </div>
      <div aria-live='polite' role='status'>
        {rerun.running ? (
          <div className='flex items-start gap-2 rounded-lg border border-orange-3 bg-orange-2 p-3 text-13 text-orange-11'>
            <Icon
              className='mt-0.5 size-4 shrink-0 animate-spin'
              icon='lucide:loader-circle'
              aria-hidden
            />
            <div>
              <p className='font-semibold'>{t`Re-running…`}</p>
              <p>{t`The agent is working on this again. The earlier result stays below until the new one is ready.`}</p>
              {live ? (
                <div className='mt-2'>
                  <AgentActivityList
                    name={nodeName}
                    startedAt={live.startedAt}
                    steps={live.steps}
                  />
                </div>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>
      {banner ? (
        <div
          className='flex items-start justify-between gap-2 rounded-lg border border-red-3 bg-red-2 p-3 text-13 text-red-11'
          role='alert'
        >
          <div>
            <p className='font-semibold'>
              {banner.kind === 'review'
                ? t`The re-run needs a person to review it.`
                : t`The re-run failed.`}
            </p>
            {banner.detail ? (
              <p className='break-words'>{banner.detail}</p>
            ) : null}
            <p>{t`The earlier result is shown below.`}</p>
          </div>
          <Button
            color='gray'
            label={t`Dismiss`}
            size='sm'
            variant='outline'
            onClick={() => setDismissedAt(banner.submittedAt)}
          />
        </div>
      ) : null}
      {quoteScreen && canEdit && !rerun.running ? (
        <div className='flex flex-wrap items-center justify-between gap-3 rounded-xl border border-gray-3 bg-surface-primary px-4 py-2.5'>
          <p className='min-w-0 flex-1 text-12 text-gray-10'>
            {t`Need a fresh price? Run the Quote Agent again. Fields you filled in yourself are kept.`}
          </p>
          <Button
            color='gray'
            disabled={isRunActive(env)}
            icon='lucide:refresh-cw'
            label={t`Re-quote`}
            size='sm'
            variant='outline'
            onClick={() => setConfirmOpen(true)}
          />
        </div>
      ) : null}
      <div
        className={rerun.running ? 'pointer-events-none opacity-60' : undefined}
      >
        <div>
          {quoteScreen && agentBlock && formView ? (
            <AgentQuoteForm
              agentBlock={agentBlock}
              formView={formView}
              readOnly={!canEdit}
              requestData={requestData}
              run={env}
              workflow={rawWorkflowData}
              onQuoteTotalChange={setQuoteTotal}
            />
          ) : screen === 'documents' && env.output ? (
            <div className='rounded-xl border border-gray-3 bg-surface-primary p-4 shadow-sm'>
              <DocumentPrepResultView output={env.output} />
            </div>
          ) : legacyResult && Object.keys(legacyResult).length > 0 ? (
            // Same card as the legacy agent tab (AgentDetailPlaceholder).
            <div className='rounded-xl border border-gray-3 bg-surface-primary p-4 shadow-sm'>
              <QualifyAgentResultView
                agentBlock={agentBlock as never}
                result={legacyResult}
                // Documents are not form data: no form fields are matched to them.
                workflow={screen === 'qualify' ? rawWorkflowData : undefined}
                formModel={
                  screen === 'qualify'
                    ? ((formView?.formModel ?? {}) as Record<string, never>)
                    : {}
                }
                hiddenFieldIds={
                  screen === 'qualify' ? formView?.hiddenFieldIds : undefined
                }
                readOnly={
                  screen !== 'qualify' || !canEdit || !formView?.onFieldChange
                }
                readOnlyFieldIds={
                  screen === 'qualify' ? formView?.readOnlyFieldIds : undefined
                }
                onFieldChange={
                  screen === 'qualify' && canEdit
                    ? formView?.onFieldChange
                    : undefined
                }
              />
            </div>
          ) : (
            <AgentResultView
              retrying={rerun.running}
              run={env}
              schema={schema}
              statusMap={statusMap}
              onOpenForm={onOpenForm}
              onRetry={
                canRetry
                  ? () =>
                      rerun.start(nodeIsCurrent, {
                        excludeDocIds: [],
                        newDocIds: [],
                      })
                  : undefined
              }
            />
          )}
        </div>
      </div>
      {run?.narrative && run.narrative.length > 0 ? (
        <AgentRunDetailsDialog
          env={env}
          lines={run.narrative}
          nodeName={nodeName}
          opened={detailsOpen}
          onClose={() => setDetailsOpen(false)}
        />
      ) : null}
      <AgentRerunDialog
        attachments={attachments}
        lastRunAt={run?.createdAt}
        nodeIsCurrent={nodeIsCurrent}
        nodeName={nodeName}
        opened={confirmOpen}
        onCancel={() => setConfirmOpen(false)}
        onConfirm={onConfirm}
        onOpenAttachments={onOpenAttachments}
      />
    </div>
  )
}

export default AgentNodeTab
