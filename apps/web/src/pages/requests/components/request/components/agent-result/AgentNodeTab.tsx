import { Icon } from '@iconify/react'
import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import {
  type AgentVersionSummary,
  getAgentRunRecord,
  type InstanceAgentRun,
} from '@/api/v6/agentRuns'
import Button from '@/components/base/button/Button'
import Modal from '@/components/base/Modal'
import useAgentBuilderStatus from '@/pages/requests/hooks/useAgentBuilderStatus'
import useAgentLive from '@/pages/requests/hooks/useAgentLive'
import useAgentRerun from '@/pages/requests/hooks/useAgentRerun'
import useAgentVersionSummary from '@/pages/requests/hooks/useAgentVersionSummary'
import type { AgentFormView } from './formView'
import AgentActivityList from './AgentActivityList'
import AgentQuoteForm from './AgentQuoteForm'
import AgentRerunDialog from './AgentRerunDialog'
import {
  buildSections,
  countAttention,
  isRunActive,
  type StatusMap,
} from './agentResultModel'
import AgentResultView from './AgentResultView'
import AgentRunCard from './AgentRunCard'

type Props = {
  activityId: string
  /** The Agent node's block (settings.agentNode.display.renderer picks the quote screen). */
  agentBlock?: { id: string; settings?: Record<string, unknown>; type: string }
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
  viewOnly?: boolean
  workflowId: number | string
  /** Switches the ticket to its form tab (editable tables are edited there). */
  onOpenForm?: () => void
}

const RunDetailsModal = ({
  opened,
  runId,
  onClose,
}: {
  opened: boolean
  runId: string
  onClose: () => void
}) => {
  const { t } = useLingui()
  const q = useQuery({
    enabled: opened,
    queryKey: ['agent-run-record', runId],
    retry: false,
    queryFn: () => getAgentRunRecord(runId),
  })
  return (
    <Modal opened={opened} width={720} onClose={onClose}>
      <div className='p-5'>
        <div className='flex items-center justify-between gap-2'>
          <h3 className='text-15 font-semibold text-gray-13'>{t`Run details`}</h3>
          <Button
            color='gray'
            label={t`Close`}
            size='sm'
            variant='outline'
            onClick={onClose}
          />
        </div>
        <div className='mt-3 max-h-[60vh] overflow-auto rounded-lg border border-gray-4 bg-gray-2 p-3'>
          {q.isLoading ? (
            <p className='text-13 text-gray-10' role='status'>{t`Loading…`}</p>
          ) : q.isError ? (
            <p className='text-13 text-red-11' role='alert'>
              {t`The run record could not be loaded.`}
            </p>
          ) : (
            <pre className='font-mono text-12 break-words whitespace-pre-wrap text-gray-12'>
              {JSON.stringify(q.data, null, 2)}
            </pre>
          )}
        </div>
      </div>
    </Modal>
  )
}

/** Body of one generic Agent node's tab on the ticket. */
const AgentNodeTab = ({
  activityId,
  agentBlock,
  formView,
  instanceId,
  isLoading,
  nodeIsCurrent,
  nodeName,
  rawWorkflowData,
  requestData,
  run,
  viewOnly,
  workflowId,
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
  const sections = useMemo(
    () => buildSections(schema, env?.output),
    [schema, env?.output],
  )
  const renderer = (
    agentBlock?.settings?.agentNode as
      undefined | { display?: { renderer?: string } }
  )?.display?.renderer
  const quoteScreen =
    renderer === 'quote-form' && Boolean(formView) && Boolean(env?.output)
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

  const onConfirm = (confirmMove: boolean) => {
    setConfirmOpen(false)
    rerun.start(confirmMove)
  }

  if (isLoading && !env) {
    return (
      <p className='p-4 text-13 text-gray-10' role='status'>
        {t`Loading the agent result…`}
      </p>
    )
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
    return (
      <div
        className='flex items-center gap-2 p-4 text-13 text-gray-11'
        role='status'
      >
        {nodeIsCurrent ? (
          <>
            <Icon
              className='size-4 animate-spin'
              icon='lucide:loader-circle'
              aria-hidden
            />
            {t`${nodeName} is starting. The result appears here when it is ready.`}
          </>
        ) : (
          t`${nodeName} has not produced a result for this request.`
        )}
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
          <h2 className='text-15 font-semibold text-gray-13'>{nodeName}</h2>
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
        <AgentRunCard
          attempt={run?.attempt}
          attention={countAttention(env, sections)}
          run={env}
          statusMap={statusMap}
          onOpenTrace={can('view') ? () => setDetailsOpen(true) : undefined}
        />
        <div className='mt-3'>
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
          ) : (
            <AgentResultView
              run={env}
              schema={schema}
              statusMap={statusMap}
              onOpenForm={onOpenForm}
            />
          )}
        </div>
      </div>
      <AgentRerunDialog
        nodeIsCurrent={nodeIsCurrent}
        nodeName={nodeName}
        opened={confirmOpen}
        onCancel={() => setConfirmOpen(false)}
        onConfirm={onConfirm}
      />
      <RunDetailsModal
        opened={detailsOpen}
        runId={env.run_id}
        onClose={() => setDetailsOpen(false)}
      />
    </div>
  )
}

export default AgentNodeTab
