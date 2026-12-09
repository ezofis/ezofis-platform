import type { Node } from '@xyflow/react'
import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useMemo } from 'react'
import type { StatusMap } from '@/pages/requests/components/request/components/agent-result/agentResultModel'
import {
  type AgentRunEnvelope,
  getAgentVersionSummaryById,
} from '@/api/v6/agentRuns'
import Button from '@/components/base/button/Button'
import InputSegmentedControl from '@/components/base/inputs/InputSegmentedControl'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputText from '@/components/base/inputs/InputText'
import InputTextarea from '@/components/base/inputs/InputTextarea'
import AgentResultView from '@/pages/requests/components/request/components/agent-result/AgentResultView'
import { useAgentBuilderStatus } from '../../../../hooks/useAgentBuilder'
import useAgentRunPanel from '../../../../hooks/useAgentRunPanel'
import {
  isTerminalStatus,
  traceItems,
} from '../../../../utils/agentRunPanelModel'
import SettingCard from '../SettingCard'
import AgentRunHistory from './AgentRunHistory'
import AgentRunMappingPreview from './AgentRunMappingPreview'
import AgentRunTrace from './AgentRunTrace'
import AgentSaveTestCase from './AgentSaveTestCase'

/**
 * The Run tab of the Agent node panel: try the agent on a typed message, files or a real ticket, watch what it does, see the answer, save it as
 * a test case. A run made here is a test run: it never writes to a ticket. Collapsed trace, plain words; technical details only when the API
 * sends them (Tenant Admin, EZOFIS staff).
 */
export default function AgentRunPanel({
  agentSlug,
  node,
}: {
  /** The agent to try when the step is not an Agent step, e.g. `ap-invoice` for the AP Agent. */
  agentSlug?: string
  node: Node
}) {
  const { t } = useLingui()
  const status = useAgentBuilderStatus()
  const p = useAgentRunPanel(node, agentSlug)
  const canRun =
    status.data?.features.testRun !== false &&
    status.data?.permissions.includes('create')
  const versionId = p.choice?.id
  const summary = useQuery({
    enabled: Boolean(versionId && p.runId),
    queryKey: ['agent-version-summary-raw', versionId],
    retry: false,
    staleTime: 10 * 60 * 1000,
    queryFn: () => getAgentVersionSummaryById(versionId as string),
  })
  const items = useMemo(() => (p.view ? traceItems(p.view) : []), [p.view])

  // Called for a named agent (the AP Agent's Test), say why nothing can run rather than showing an empty card.
  if (agentSlug && status.data && (!canRun || p.versionsMissing)) {
    return (
      <p className='rounded-lg border border-dashed border-gray-4 bg-gray-1 p-3 text-13 text-gray-11'>
        {!canRun
          ? t`Testing agents is not turned on for your organisation, or you can't create agents. Ask your admin to turn on the agent builder.`
          : t`The ${agentSlug} agent isn't in your agent builder yet, so there is nothing to test. Add it in Agents first.`}
      </p>
    )
  }
  if (!p.slug || !canRun) return null

  const runStatus = p.view?.status ?? ''
  const running = Boolean(p.runId) && !isTerminalStatus(runStatus)
  const envelope = (p.view?.run ?? null) as AgentRunEnvelope | null
  const statusLine: Record<string, string> = {
    cancelled: t`The run was stopped.`,
    failed: t`The run failed.`,
    queued: t`Waiting to start...`,
    review: t`The agent finished and asks for a person to review.`,
    running: t`Running...`,
    succeeded: t`The agent finished.`,
  }
  const versionLabel = (c: { key: string; number: number }) => {
    const number = c.number
    return c.key === 'draft'
      ? t`Latest saved (version ${number}, not live yet)`
      : t`Published (version ${number})`
  }
  const options = p.choices.map((c) => ({ id: c.key, name: versionLabel(c) }))
  const reason = p.startError.replace('bad_input: ', '')
  const problem = p.startError
    ? p.startError.startsWith('ticket_or_node_not_found')
      ? t`That ticket was not found on this workflow, or this node is not saved in the workflow yet. Save the workflow and try again.`
      : p.startError.startsWith('forbidden')
        ? t`You cannot open that ticket's workflow.`
        : p.startError.startsWith('bad_input')
          ? t`The ticket's inputs could not be prepared: ${reason}`
          : t`The run could not start.`
    : ''
  const technical = p.view && !p.view.restricted ? p.view.run : null
  const usage = (technical?.usage ?? {}) as {
    tokens_in?: number
    tokens_out?: number
  }
  const tokensIn = usage.tokens_in ?? 0
  const tokensOut = usage.tokens_out ?? 0

  return (
    <SettingCard
      description={t`Try the agent on a message, files or a real ticket and see what it does.`}
      icon='lucide:flask-conical'
      iconClassName='text-green-10'
      testId='agent-run-panel'
      title={t`Run and test`}
    >
      <p
        className='rounded-lg bg-gray-2 px-2.5 py-1.5 text-12 text-gray-11'
        data-testid='test-run-notice'
      >
        {t`This is a test run. Nothing is written to any ticket or form.`}
      </p>

      <InputSegmentedControl
        options={[
          { id: 'message', name: t`Message or files` },
          { id: 'ticket', name: t`A real ticket` },
        ]}
        value={{
          id: p.mode,
          name: p.mode === 'message' ? t`Message or files` : t`A real ticket`,
        }}
        onChange={(o) => p.setMode(o.id === 'ticket' ? 'ticket' : 'message')}
      />

      {p.mode === 'message' ? (
        <div className='space-y-2'>
          <InputTextarea
            label={t`Message`}
            minRows={3}
            value={p.message}
            autosize
            onChange={p.setMessage}
          />
          <input
            accept='.pdf,.eml,.msg,.txt,.docx,.xlsx,.csv,image/*'
            aria-label={t`Files`}
            className='block w-full text-12 text-gray-11 file:mr-2 file:rounded-lg file:border-0 file:bg-gray-3 file:px-3 file:py-1.5 file:text-12'
            data-testid='run-files'
            type='file'
            multiple
            onChange={(e) => p.setFiles(Array.from(e.target.files || []))}
          />
        </div>
      ) : (
        <div className='space-y-1'>
          <InputText
            description={t`Paste the address of the ticket from your browser, or the ticket's id. The agent gets what this node would send for that ticket.`}
            label={t`Ticket`}
            value={p.ticketText}
            onChange={p.setTicketText}
          />
          {p.ticketText.trim() && !p.ticket ? (
            <p
              className='text-11 text-orange-11'
              data-testid='ticket-unreadable'
            >
              {t`No ticket could be read from this. Open the ticket, copy the address from the browser and paste it here.`}
            </p>
          ) : null}
        </div>
      )}

      {options.length > 1 ? (
        <InputSelect
          label={t`Version to run`}
          options={options}
          rightSectionIcon='lucide:chevrons-up-down'
          value={options.find((o) => o.id === p.choiceKey) ?? options[0]}
          onChange={(v) => v && p.setChoiceKey(v.id as 'draft' | 'published')}
        />
      ) : null}

      <Button
        color='primary'
        data-testid='run-start'
        disabled={!p.canStart}
        icon='lucide:play'
        label={t`Run`}
        loading={p.starting}
        size='sm'
        variant='outline'
        onClick={() => void p.start()}
      />
      {!p.versionsLoading && p.choices.length === 0 ? (
        <p className='text-11 text-gray-9'>{t`This agent has no version to run yet.`}</p>
      ) : null}
      {problem ? (
        <p className='text-12 text-red-11' data-testid='run-problem'>
          {problem}
        </p>
      ) : null}

      {p.runId ? (
        <div className='space-y-2' data-testid='run-result'>
          <p
            className='text-12 font-medium text-gray-12'
            data-testid='run-status'
          >
            {p.viewing === 'history' ? t`An earlier run` : t`This test run`}
            {' · '}
            {statusLine[runStatus] ?? t`Running...`}
          </p>
          {p.viewing === 'history' ? (
            <p className='text-11 text-gray-9'>{t`This is a saved record. Nothing is run again.`}</p>
          ) : null}
          {p.view ? (
            <AgentRunTrace items={items} running={running} />
          ) : (
            <p className='text-12 text-gray-10' data-testid='run-starting'>
              {t`Starting...`}
            </p>
          )}
          {p.view?.run?.error ? (
            <p className='text-12 text-red-11'>{String(p.view.run.error)}</p>
          ) : null}
          {envelope && p.finished ? (
            <>
              <AgentResultView
                run={envelope}
                schema={
                  summary.data?.output_schema as Parameters<
                    typeof AgentResultView
                  >[0]['schema']
                }
                statusMap={
                  (summary.data?.display as { status_map?: StatusMap })
                    ?.status_map
                }
              />
              <AgentRunMappingPreview agent={p.agent} runId={p.runId} />
              {p.input && envelope.output ? (
                <AgentSaveTestCase
                  input={p.input}
                  key={p.runId}
                  output={envelope.output}
                  slug={p.slug}
                />
              ) : null}
            </>
          ) : null}
          {technical ? (
            <dl
              className='grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-lg border border-gray-3 bg-gray-2 p-2.5 text-11 text-gray-11'
              data-testid='run-technical'
            >
              <dt className='col-span-2 font-semibold'>{t`Technical details (administrators only)`}</dt>
              {technical.model_ref ? (
                <>
                  <dt>{t`Model`}</dt>
                  <dd className='break-all'>{String(technical.model_ref)}</dd>
                </>
              ) : null}
              {technical.usage ? (
                <>
                  <dt>{t`Tokens`}</dt>
                  <dd>{t`${tokensIn} in, ${tokensOut} out`}</dd>
                </>
              ) : null}
              {technical.run_id ? (
                <>
                  <dt>{t`Run id`}</dt>
                  <dd className='break-all'>{String(technical.run_id)}</dd>
                </>
              ) : null}
            </dl>
          ) : null}
        </div>
      ) : null}

      <AgentRunHistory openId={p.runId} slug={p.slug} onOpen={p.open} />
    </SettingCard>
  )
}
