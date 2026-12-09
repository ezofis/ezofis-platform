import type { Node } from '@xyflow/react'
import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useEdges, useNodes } from '@xyflow/react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { StatusMap } from '@/pages/requests/components/request/components/agent-result/agentResultModel'
import {
  type AgentRunEnvelope,
  getAgentVersionSummaryById,
} from '@/api/v6/agentRuns'
import Badge, { type BadgeColor } from '@/components/base/Badge'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputText from '@/components/base/inputs/InputText'
import InputTextarea from '@/components/base/inputs/InputTextarea'
import {
  chipForRun,
  formatDuration,
  scorePercent,
} from '@/pages/requests/components/request/components/agent-result/agentResultModel'
import AgentResultView from '@/pages/requests/components/request/components/agent-result/AgentResultView'
import { useAgentBuilderStatus } from '../../../../hooks/useAgentBuilder'
import useAgentRunPanel from '../../../../hooks/useAgentRunPanel'
import {
  isTerminalStatus,
  traceItems,
} from '../../../../utils/agentRunPanelModel'
import AgentRunHistory from './AgentRunHistory'
import AgentRunMappingPreview from './AgentRunMappingPreview'
import AgentSaveTestCase from './AgentSaveTestCase'

const toneColor: Record<string, BadgeColor> = {
  danger: 'red',
  info: 'blue',
  neutral: 'gray',
  success: 'green',
  warning: 'orange',
}

/**
 * The Test view of the tabbed Agent panel, as in the design: "Back to settings", one card to pick what to try (a file, or a past request),
 * a full-width Run test, then a short result card (outcome, how sure, where it goes, what it did) with everything else behind "See everything
 * it found". Same runs as the Run and test card: a test run never writes to a ticket.
 */
export default function AgentTestView({
  node,
  onBack,
}: {
  node: Node
  onBack: () => void
}) {
  const { t } = useLingui()
  const status = useAgentBuilderStatus()
  const p = useAgentRunPanel(node)
  const nodes = useNodes()
  const edges = useEdges()
  const fileRef = useRef<HTMLInputElement>(null)
  const [showMessage, setShowMessage] = useState(false)
  const [showAll, setShowAll] = useState(false)
  const [timing, setTiming] = useState<{
    end?: number
    runId: string
    start: number
  } | null>(null)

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

  const runStatus = p.view?.status ?? ''
  const running = Boolean(p.runId) && !isTerminalStatus(runStatus)

  // How long a run made here took, when the API doesn't say (it only tells administrators).
  useEffect(() => {
    if (!p.runId || p.viewing === 'history') return
    setTiming((prev) =>
      prev?.runId === p.runId ? prev : { runId: p.runId, start: Date.now() },
    )
  }, [p.runId, p.viewing])
  useEffect(() => {
    if (!running && p.runId)
      setTiming((prev) =>
        prev && prev.runId === p.runId && !prev.end
          ? { ...prev, end: Date.now() }
          : prev,
      )
  }, [running, p.runId])
  useEffect(() => setShowAll(false), [p.runId])

  if (!p.slug || !canRun) return null

  const envelope = (p.view?.run ?? null) as AgentRunEnvelope | null
  const statusMap = (summary.data?.display as { status_map?: StatusMap })
    ?.status_map
  const chip = envelope ? chipForRun(envelope, statusMap) : null
  const score = scorePercent(envelope?.display?.score ?? null)
  const outcome = envelope?.outcome ?? p.view?.outcome ?? ''
  const edgeId = outcome ? p.agent.outcomes?.[outcome] : undefined
  const targetId = edges.find((e) => e.id === edgeId)?.target
  const target = targetId
    ? String(nodes.find((n) => n.id === targetId)?.data?.label || '')
    : ''
  const latency =
    envelope?.usage?.latency_ms ??
    (timing?.runId === p.runId && timing.end
      ? timing.end - timing.start
      : undefined)

  const isInvoice = p.slug === 'ap-invoice'
  const fileNames = p.files.map((f) => f.name).join(', ')
  const reason = p.startError.replace('bad_input: ', '')
  const problem = p.startError
    ? p.startError.startsWith('ticket_or_node_not_found')
      ? t`That request was not found on this workflow, or this step is not saved in the workflow yet. Save the workflow and try again.`
      : p.startError.startsWith('forbidden')
        ? t`You cannot open that request's workflow.`
        : p.startError.startsWith('bad_input')
          ? t`The request's inputs could not be prepared: ${reason}`
          : t`The run could not start.`
    : ''
  const versionLabel = (c: { key: string; number: number }) => {
    const number = c.number
    return c.key === 'draft'
      ? t`Latest saved (version ${number}, not live yet)`
      : t`Published (version ${number})`
  }
  const options = p.choices.map((c) => ({ id: c.key, name: versionLabel(c) }))
  const headline = [
    score !== undefined ? t`${score}% sure` : '',
    target ? t`goes to ${target}` : '',
  ]
    .filter(Boolean)
    .join(' · ')
  const technical = p.view && !p.view.restricted ? p.view.run : null
  const usage = (technical?.usage ?? {}) as {
    tokens_in?: number
    tokens_out?: number
  }
  const tokensIn = usage.tokens_in ?? 0
  const tokensOut = usage.tokens_out ?? 0

  return (
    <div
      className='animate-in fade-in flex flex-col gap-4 duration-200'
      data-testid='agent-test-view'
    >
      <button
        className='flex items-center gap-1 self-start text-13 font-medium text-wf-label transition-colors hover:text-wf-ink'
        type='button'
        onClick={onBack}
      >
        <Icon className='size-4' name='lucide:chevron-left' />
        {t`Back to settings`}
      </button>

      <section className='flex flex-col gap-3 rounded-xl border border-wf-line bg-surface p-4'>
        <h3 className='text-14 font-semibold text-wf-ink'>
          {isInvoice ? t`Try it on an invoice` : t`Try it on a document`}
        </h3>

        {p.mode === 'message' ? (
          <div className='flex h-10 items-center gap-2 rounded-lg border border-dashed border-wf-input px-3'>
            <button
              className='flex min-w-0 flex-1 items-center gap-2 text-left text-13'
              type='button'
              onClick={() => fileRef.current?.click()}
            >
              {fileNames ? (
                <span className='truncate text-wf-ink'>{fileNames}</span>
              ) : (
                <span className='flex items-center gap-1.5 text-wf-muted'>
                  <Icon className='size-4' name='lucide:paperclip' />
                  {t`Choose a file`}
                </span>
              )}
            </button>
            <button
              className='shrink-0 text-12 text-wf-muted transition-colors hover:text-wf-brand'
              type='button'
              onClick={() => p.setMode('ticket')}
            >
              {t`or a past request`}
            </button>
            <input
              accept='.pdf,.eml,.msg,.txt,.docx,.xlsx,.csv,image/*'
              aria-label={t`Files`}
              className='hidden'
              data-testid='run-files'
              ref={fileRef}
              type='file'
              multiple
              onChange={(e) => p.setFiles(Array.from(e.target.files || []))}
            />
          </div>
        ) : (
          <div className='flex flex-col gap-1'>
            <div className='flex items-end gap-2'>
              <InputText
                className='flex-1'
                placeholder={t`Paste the request's address or id`}
                value={p.ticketText}
                onChange={p.setTicketText}
              />
              <button
                className='h-9 shrink-0 text-12 text-wf-muted transition-colors hover:text-wf-brand'
                type='button'
                onClick={() => p.setMode('message')}
              >
                {t`or a file`}
              </button>
            </div>
            {p.ticketText.trim() && !p.ticket ? (
              <p
                className='text-11 text-orange-11'
                data-testid='ticket-unreadable'
              >
                {t`No request could be read from this. Open the request, copy the address from the browser and paste it here.`}
              </p>
            ) : null}
          </div>
        )}

        {p.mode === 'message' &&
          (showMessage || p.message ? (
            <InputTextarea
              label={t`Message`}
              minRows={2}
              value={p.message}
              autosize
              onChange={p.setMessage}
            />
          ) : (
            <button
              className='self-start text-12 font-medium text-wf-brand hover:underline'
              type='button'
              onClick={() => setShowMessage(true)}
            >
              {t`+ Add a message`}
            </button>
          ))}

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
          className='h-11 w-full justify-center text-14'
          color='primary'
          data-testid='run-start'
          disabled={!p.canStart}
          label={t`Run test`}
          loading={p.starting}
          variant='solid'
          onClick={() => void p.start()}
        />
        <p className='text-12 text-wf-body' data-testid='test-run-notice'>
          {t`Uses your unsaved changes. Nothing is saved or sent.`}
        </p>
        {!p.versionsLoading && p.choices.length === 0 ? (
          <p className='text-12 text-wf-muted'>{t`This agent has no version to run yet.`}</p>
        ) : null}
        {problem ? (
          <p className='text-12 text-red-11' data-testid='run-problem'>
            {problem}
          </p>
        ) : null}
      </section>

      {p.runId ? (
        <section
          data-testid='run-result'
          className={
            !running && chip?.tone === 'success'
              ? 'flex flex-col gap-2.5 rounded-xl border border-green-5 bg-surface p-4'
              : !running && chip?.tone === 'danger'
                ? 'flex flex-col gap-2.5 rounded-xl border border-red-5 bg-surface p-4'
                : 'flex flex-col gap-2.5 rounded-xl border border-wf-line bg-surface p-4'
          }
        >
          <div className='flex items-center gap-2'>
            {running || !chip ? (
              <span
                className='flex items-center gap-1.5 text-13 font-semibold text-wf-ink'
                data-testid='run-status'
              >
                <Icon
                  className='size-4 animate-spin text-wf-brand'
                  name='lucide:loader-2'
                />
                {runStatus === 'queued'
                  ? t`Waiting to start...`
                  : t`Running...`}
              </span>
            ) : (
              <>
                <Badge
                  color={toneColor[chip.tone] ?? 'gray'}
                  label={chip.label}
                />
                <span
                  className='min-w-0 flex-1 truncate text-13 font-semibold text-wf-ink'
                  data-testid='run-status'
                >
                  {headline}
                </span>
              </>
            )}
            {!running && latency ? (
              <span className='ml-auto shrink-0 text-12 text-wf-muted'>
                {formatDuration(latency)}
              </span>
            ) : null}
          </div>
          {p.viewing === 'history' ? (
            <p className='text-11 text-wf-muted'>{t`An earlier run. Nothing is run again.`}</p>
          ) : null}

          {items.length > 0 ? (
            <ul className='flex flex-col gap-1.5' data-testid='run-trace'>
              {items.map((item) => (
                <li
                  className='flex items-start gap-2 text-13 text-wf-ink'
                  key={item.index}
                >
                  <Icon
                    className={
                      item.tone === 'warning'
                        ? 'mt-0.5 size-3.5 shrink-0 text-orange-10'
                        : 'mt-0.5 size-3.5 shrink-0 text-green-10'
                    }
                    name={
                      item.tone === 'warning'
                        ? 'lucide:triangle-alert'
                        : 'lucide:check'
                    }
                  />
                  <span>{item.text}</span>
                </li>
              ))}
            </ul>
          ) : null}
          {p.view?.run?.error ? (
            <p className='text-12 text-red-11'>{String(p.view.run.error)}</p>
          ) : null}

          {envelope && p.finished ? (
            <>
              <button
                aria-expanded={showAll}
                className='self-start text-13 font-semibold text-wf-brand hover:underline'
                type='button'
                onClick={() => setShowAll((v) => !v)}
              >
                {showAll ? t`Show less` : t`See everything it found`}
              </button>
              {showAll ? (
                <div className='flex flex-col gap-3 border-t border-wf-line pt-3'>
                  <AgentResultView
                    run={envelope}
                    statusMap={statusMap}
                    schema={
                      summary.data?.output_schema as Parameters<
                        typeof AgentResultView
                      >[0]['schema']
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
                  {technical ? (
                    <dl
                      className='grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-lg border border-gray-3 bg-gray-2 p-2.5 text-11 text-gray-11'
                      data-testid='run-technical'
                    >
                      <dt className='col-span-2 font-semibold'>{t`Technical details (administrators only)`}</dt>
                      {technical.model_ref ? (
                        <>
                          <dt>{t`Model`}</dt>
                          <dd className='break-all'>
                            {String(technical.model_ref)}
                          </dd>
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
                          <dd className='break-all'>
                            {String(technical.run_id)}
                          </dd>
                        </>
                      ) : null}
                    </dl>
                  ) : null}
                </div>
              ) : null}
            </>
          ) : null}
        </section>
      ) : null}

      <AgentRunHistory openId={p.runId} slug={p.slug} onOpen={p.open} />
    </div>
  )
}
