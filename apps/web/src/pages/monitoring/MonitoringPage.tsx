import type { CSSProperties, ReactNode } from 'react'
import { Icon } from '@iconify/react'
import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useMemo, useRef, useState } from 'react'
import {
  type AuditEnvironment,
  type AuditStatus,
  getAuditStatus,
} from '@/api/v6/auditLogs'
import { getCreditsMaster } from '@/api/v6/billing'
import {
  getMonitoring,
  getMonitoringAlerts,
  type MonitoringAgent,
  type MonitoringRange,
  type MonitoringSnapshot,
} from '@/api/v6/monitoring'
import Button from '@/components/base/button/Button'
import EmptyState from '@/components/base/EmptyState'
import Table from '@/components/base/table/Table'
import Tab from '@/components/base/tabs/Tab'
import Tabs from '@/components/base/tabs/Tabs'
import CustomFilter from '@/components/common/CustomFilter'
import AuditEventDialog from '@/pages/settings/components/audit-logs/AuditEventDialog'
import {
  eventTitle,
  formatDuration,
  targetLabel,
} from '@/pages/settings/components/audit-logs/auditLabels'
import AuditPlace from '@/pages/settings/components/audit-logs/AuditPlace'
import SettingsPageHeader from '@/pages/settings/components/SettingsPageHeader'
import cn from '@/utils/cn'
import { formatDatetime } from '@/utils/dayjs'
import { pickSingleFilterValue } from '@/utils/filterUtils'
import { AlertsSection } from './MonitoringAlerts'
import './monitoring.css'
import {
  ChartLegend,
  Delta,
  HBars,
  LinesChart,
  Panel,
  SectionHeading,
  StackedBars,
  TargetLine,
  Tile,
} from './MonitoringCharts'
import {
  agentHealth,
  causeLabel,
  change,
  COLORS,
  formatCredits,
  type Health,
  HEALTH_CLASS,
  P95_TARGET_MS,
  percent,
  pointLabel,
  SERIES_COLORS,
  systemHealth,
} from './monitoringFormat'
import { LiveContext } from './monitoringMotion'

export type MonitoringSection =
  | 'overview'
  | 'agents'
  | 'failures'
  | 'performance'
  | 'systems'
  | 'activity'
  | 'alerts'

const REFRESH_MS = 5 * 60_000
/** Live Monitoring reloads every 30 seconds; the 7 and 30 day views every minute (they change slowly). */
const LIVE_REFRESH_MS = 30_000
const LONG_RANGE_REFRESH_MS = 60_000
/** Time filter options, in this order. */
const RANGES: MonitoringRange[] = ['1h', '24h', '7d', '30d']
const TARGET_S = P95_TARGET_MS / 1000

/** Words for the chosen time range, used across the page ("last 24 hours", "previous 24 hours", "per hour"). */
type RangeText = { lower: string; name: string; per: string; prev: string }

/**
 * How the platform and every AI agent are running: volume, failures, speed, connected systems, sign-ins and alerts,
 * from the customer's log database, laid out as the Monitoring design (one page of sections with a section menu).
 * Live: updates every 30 seconds (every minute for 7 and 30 days). A failed run opens the same popup as Audit & Logs.
 */
export function Monitoring({ status }: { status: AuditStatus }) {
  const { t } = useLingui()
  const navigate = useNavigate()
  const [section, setSection] = useState<MonitoringSection>('overview')
  const [range, setRange] = useState<MonitoringRange>('24h')
  const [agent, setAgent] = useState('')
  const [environment, setEnvironment] = useState<AuditEnvironment>(
    status.environment ?? 'app',
  )
  const [openFailure, setOpenFailure] = useState<number | null>(null)
  const scroller = useRef<HTMLDivElement>(null)

  const query = { agent: agent || undefined, environment, range }
  // Every range is live: the newest points pulse, a bar counts down to the next update, and charts glide to it.
  const refreshMs =
    range === '1h' || range === '24h' ? LIVE_REFRESH_MS : LONG_RANGE_REFRESH_MS
  const snapshot = useQuery({
    queryKey: ['monitoring', query],
    refetchInterval: refreshMs,
    staleTime: refreshMs / 2,
    queryFn: ({ signal }) => getMonitoring(query, signal),
  })
  const data = snapshot.data
  const updatedAt = snapshot.dataUpdatedAt
    ? formatDatetime(new Date(snapshot.dataUpdatedAt).toISOString(), 'datetime')
    : ''

  const openAuditLogs = (agentName?: string) => {
    void navigate({
      search: { agent: agentName || undefined, page: 'audit-monitoring' },
      to: '/settings',
    })
  }

  const rangeText: Record<MonitoringRange, RangeText> = {
    '1h': {
      lower: t`last hour`,
      name: t`Last hour`,
      per: t`every 5 minutes`,
      prev: t`previous hour`,
    },
    '7d': {
      lower: t`last 7 days`,
      name: t`Last 7 days`,
      per: t`per hour`,
      prev: t`previous 7 days`,
    },
    '24h': {
      lower: t`last 24 hours`,
      name: t`Last 24 hours`,
      per: t`per hour`,
      prev: t`previous 24 hours`,
    },
    '30d': {
      lower: t`last 30 days`,
      name: t`Last 30 days`,
      per: t`per day`,
      prev: t`previous 30 days`,
    },
  }
  const words = rangeText[range]
  const { lower: period, name: periodName, prev } = words

  const sections: Array<{
    icon: string
    id: MonitoringSection
    label: string
  }> = [
    { icon: 'lucide:layout-dashboard', id: 'overview', label: t`Overview` },
    { icon: 'lucide:sparkles', id: 'agents', label: t`AI agents` },
    { icon: 'lucide:circle-x', id: 'failures', label: t`Failures` },
    { icon: 'lucide:gauge', id: 'performance', label: t`Performance` },
    { icon: 'lucide:plug', id: 'systems', label: t`Connected systems` },
    { icon: 'lucide:log-in', id: 'activity', label: t`Sign-ins & activity` },
    { icon: 'lucide:bell', id: 'alerts', label: t`Alerts` },
  ]

  const goTo = (id: MonitoringSection) => {
    setSection(id)
    scroller.current
      ?.querySelector(`#monitoring-${id}`)
      ?.scrollIntoView?.({ behavior: 'smooth', block: 'start' })
  }
  /** The section menu follows the scroll: the last section whose heading has reached the top. */
  const onScroll = () => {
    const box = scroller.current
    if (!box) return
    const top = box.getBoundingClientRect().top + 80
    let current: MonitoringSection = 'overview'
    box.querySelectorAll<HTMLElement>('[data-section]').forEach((el) => {
      if (el.getBoundingClientRect().top <= top)
        current = el.dataset.section as MonitoringSection
    })
    if (box.scrollTop + box.clientHeight >= box.scrollHeight - 4)
      current = 'alerts'
    setSection(current)
  }

  const defaultEnv: AuditEnvironment = status.environment ?? 'app'
  const agentNames = useMemo(
    () =>
      [...status.agents].sort(
        (a, b) =>
          Number(b.kind === 'builtin') - Number(a.kind === 'builtin') ||
          a.name.localeCompare(b.name),
      ),
    [status.agents],
  )
  // Same filter bar as Audit & Logs: agent first, time and environment as chips.
  const agentFilterOptions = agentNames.map((a) => {
    const kind =
      a.kind === 'builtin'
        ? t`Built-in`
        : a.kind === 'builder'
          ? t`Agent Builder`
          : null
    return { label: kind ? `${a.name} (${kind})` : a.name, value: a.name }
  })
  const anyFilter =
    Boolean(agent) || range !== '24h' || environment !== defaultEnv
  const who = agent || t`All agents`
  const runningNow = data?.running ?? 0
  const runningText = runningNow.toLocaleString()
  const from = data ? formatDatetime(data.from, 'datetime') : ''

  return (
    <LiveContext.Provider value>
      <main className='flex h-full min-h-0 flex-col overflow-hidden bg-[var(--surface)]'>
        <SettingsPageHeader
          title={t`Live Monitoring`}
          actions={
            <Button
              color='gray'
              icon='lucide:list'
              label={t`Open Audit & Logs`}
              size='md'
              variant='outline'
              onClick={() => openAuditLogs()}
            />
          }
          leading={
            <p className='text-13 text-gray-11'>
              {t`How the platform and every AI agent are running: volume, failures, speed, connected systems and alerts`}
            </p>
          }
        />

        {/* Filters, as on Audit & Logs */}
        <div className='border-b border-gray-3 bg-surface px-4 py-2'>
          <CustomFilter
            activeFilters={{ agent, environment, range }}
            showReset={anyFilter}
            hideSearch
            actionButtons={[
              {
                color: 'gray',
                disabled: snapshot.isFetching,
                icon: 'tabler:refresh',
                id: 'refresh',
                isIconButton: true,
                tooltip: t`Refresh`,
                variant: 'outline',
                onClick: () => void snapshot.refetch(),
              },
              {
                color: 'gray',
                icon: 'lucide:bell',
                id: 'alert-rules',
                label: t`Alert rules`,
                variant: 'outline',
                onClick: () => goTo('alerts'),
              },
            ]}
            filters={[
              { id: 'agent', label: t`Agent`, options: agentFilterOptions },
            ]}
            moreFilters={[
              {
                id: 'range',
                label: t`Time`,
                options: RANGES.map((r) => ({
                  label: rangeText[r].name,
                  value: r,
                })),
              },
              {
                id: 'environment',
                label: t`Environment`,
                options: [
                  { label: t`App`, value: 'app' },
                  { label: t`Sandbox`, value: 'sandbox' },
                ],
              },
            ]}
            onFilterChange={(id, value) => {
              const current =
                id === 'range'
                  ? range
                  : id === 'environment'
                    ? environment
                    : agent
              const first = pickSingleFilterValue(value, current)
              if (id === 'range') setRange((first as MonitoringRange) || '24h')
              else if (id === 'environment')
                setEnvironment((first as AuditEnvironment) || defaultEnv)
              else if (id === 'agent') setAgent(first)
            }}
            onReset={() => {
              setAgent('')
              setRange('24h')
              setEnvironment(defaultEnv)
            }}
          />
        </div>

        {/* What is being shown */}
        <div
          aria-live='polite'
          className='flex flex-wrap items-center gap-1.5 border-b border-primary-4 bg-primary-2 px-4 py-2 text-[12.5px] text-gray-12'
        >
          <Icon className='text-primary-10' icon='lucide:clock' width={15} />
          <span>
            {t`Showing`} <b className='text-primary-11'>{words.lower}</b>
            {from ? ` (${t`${from} to now`})` : ''}
            {t`, compared with the ${prev}`}
          </span>
          <span className='text-gray-8'>·</span>
          <Icon className='text-primary-10' icon='lucide:cpu' width={15} />
          <b className='text-primary-11'>{who}</b>
          {agent ? (
            <button
              className='ml-1 rounded-md border border-primary-7 bg-surface px-2 py-px text-12 font-medium text-primary-11'
              type='button'
              onClick={() => setAgent('')}
            >
              {t`Clear agent`}
            </button>
          ) : null}
          {data ? (
            <>
              <span className='text-gray-8'>·</span>
              <span
                className={cn(
                  'inline-flex items-center gap-1.5 font-semibold',
                  runningNow > 0 ? 'text-green-11' : 'text-gray-10',
                )}
              >
                <span className='relative flex size-2'>
                  {runningNow > 0 ? (
                    <span className='absolute inline-flex size-full animate-ping rounded-full bg-green-9 opacity-60 motion-reduce:hidden' />
                  ) : null}
                  <span
                    className={cn(
                      'relative inline-flex size-2 rounded-full',
                      runningNow > 0 ? 'bg-green-9' : 'bg-gray-6',
                    )}
                  />
                </span>
                {t`${runningText} running now`}
              </span>
            </>
          ) : null}
          <span className='ml-auto inline-flex items-center gap-1.5 text-12 text-gray-10'>
            {snapshot.dataUpdatedAt ? (
              <span className='inline-flex items-center gap-1 rounded-full bg-red-3 px-2 py-px text-11 font-semibold text-red-11'>
                <span className='size-1.5 animate-pulse rounded-full bg-red-9 motion-reduce:animate-none' />
                {t`Live`}
              </span>
            ) : null}
            {snapshot.dataUpdatedAt
              ? refreshMs === LIVE_REFRESH_MS
                ? t`Updated ${updatedAt} · every 30 s`
                : t`Updated ${updatedAt} · every minute`
              : ''}
            {snapshot.dataUpdatedAt ? (
              // Fills up until the next refresh, then starts again with the new data.
              <span
                className='h-1 w-12 overflow-hidden rounded-full bg-gray-3'
                title={t`Next update`}
                aria-hidden
              >
                <span
                  className='mon-countdown block h-full rounded-full bg-primary-9'
                  key={snapshot.dataUpdatedAt}
                  style={
                    {
                      '--mon-refresh': `${refreshMs}ms`,
                    } as CSSProperties
                  }
                />
              </span>
            ) : null}
          </span>
        </div>

        {/* Sections: the page's old tab row; a tab jumps to its section and follows the scroll. */}
        <div className='bg-surface px-4'>
          <Tabs
            value={section}
            onChange={(v) => v && goTo(v as MonitoringSection)}
          >
            {sections.map((x) => (
              <Tab icon={x.icon} key={x.id} label={x.label} value={x.id} />
            ))}
          </Tabs>
        </div>

        <div className='flex min-h-0 flex-1'>
          <div
            className='min-w-0 flex-1 overflow-y-auto bg-gray-2 p-4'
            ref={scroller}
            onScroll={onScroll}
          >
            {snapshot.isLoading ? (
              <div className='py-16 text-center text-13 text-gray-9'>{t`Loading…`}</div>
            ) : snapshot.isError || !data ? (
              <div className='py-16 text-center text-13 text-red-11'>{t`Live Monitoring could not be loaded. Try again.`}</div>
            ) : (
              <>
                <Section
                  id='overview'
                  note={`${periodName}, ${agent || t`all agents`}`}
                  title={t`Overview`}
                >
                  <Overview
                    data={data}
                    environment={environment}
                    words={words}
                    onAlerts={() => goTo('alerts')}
                  />
                </Section>
                <Section id='agents' title={t`AI agents`}>
                  <Agents data={data} words={words} onOpen={openAuditLogs} />
                </Section>
                <Section id='failures' title={t`Failures`}>
                  <Failures data={data} words={words} onOpen={setOpenFailure} />
                </Section>
                <Section id='performance' title={t`Performance`}>
                  <Performance data={data} words={words} />
                </Section>
                <Section
                  id='systems'
                  note={t`Systems the agents call, ${period}`}
                  title={t`Connected systems`}
                >
                  <Systems data={data} />
                </Section>
                <Section
                  id='activity'
                  title={t`Sign-ins & activity`}
                  note={
                    agent
                      ? t`${periodName} · not filtered by agent`
                      : words.name
                  }
                >
                  <Activity data={data} words={words} />
                </Section>
              </>
            )}
            <Section id='alerts' title={t`Alerts`}>
              <AlertsSection
                agents={agentNames.map((a) => a.name)}
                environment={environment}
              />
            </Section>
          </div>
        </div>

        <AuditEventDialog
          environment={environment}
          events={data?.latestFailures ?? []}
          index={openFailure}
          onClose={() => setOpenFailure(null)}
          onIndexChange={setOpenFailure}
        />
      </main>
    </LiveContext.Provider>
  )
}

/** Dashboard › Monitoring entry: the page once Audit & Logs is on for this customer, otherwise how to turn it on. */
export default function MonitoringPage() {
  const { t } = useLingui()
  const status = useQuery({
    queryFn: getAuditStatus,
    queryKey: ['audit-logs', 'status'],
    retry: false,
    staleTime: 60_000,
  })
  if (status.isLoading)
    return (
      <div className='flex h-full items-center justify-center text-13 text-gray-9'>{t`Loading…`}</div>
    )
  if (!status.data?.enabled)
    return (
      <div className='flex justify-center px-4 py-16'>
        <EmptyState
          description={t`Live Monitoring reads the customer's log database. It starts once Audit & Logs is on for this account.`}
          icon='lucide:activity'
          title={t`Live Monitoring is not on yet`}
        />
      </div>
    )
  return <Monitoring status={status.data} />
}

// ---------------------------------------------------------------- sections

function Activity({
  data,
  words,
}: {
  data: MonitoringSnapshot
  words: RangeText
}) {
  const { t } = useLingui()
  const { lower: period, per } = words
  const categoryLabels: Record<string, string> = {
    access: t`Roles & access`,
    agent: t`AI agents`,
    billing: t`Credits & billing`,
    connector: t`Integrations`,
    data: t`Data changes`,
    sign_in: t`Sign-in & security`,
    system: t`System`,
    users: t`Users`,
    workflow: t`Workflows & requests`,
    settings: t`Settings`,
  }
  const signSeries = [
    { color: SERIES_COLORS[0], key: 'succeeded', label: t`Successful` },
    { color: SERIES_COLORS[1], key: 'failed', label: t`Failed` },
  ]
  const any = data.signIns.some((p) => p.succeeded + p.failed > 0)
  return (
    <div className='grid grid-cols-1 gap-3 xl:grid-cols-2'>
      <Panel subtitle={t`Successful and failed`} title={t`Sign-ins ${per}`}>
        <ChartLegend
          items={signSeries.map((s) => ({ color: s.color, label: s.label }))}
          shape='line'
        />
        {any ? (
          <LinesChart
            data={data.signIns}
            height={200}
            range={data.range}
            series={signSeries}
          />
        ) : (
          <Empty>{t`No sign-ins in this period.`}</Empty>
        )}
      </Panel>
      <Panel
        subtitle={t`Everything recorded in the Audit log, ${period}`}
        title={t`Audit events by category`}
      >
        {data.categories.length === 0 ? (
          <Empty>{t`No events in this period.`}</Empty>
        ) : (
          <HBars
            items={data.categories.map((c) => ({
              label: categoryLabels[c.category] ?? c.category,
              value: c.events,
            }))}
          />
        )}
      </Panel>
    </div>
  )
}

function Agents({
  data,
  words,
  onOpen,
}: {
  data: MonitoringSnapshot
  words: RangeText
  onOpen: (name: string) => void
}) {
  const { t } = useLingui()
  const { lower: period, per } = words
  const [asTable, setAsTable] = useState(false)
  const one = data.agent

  // One line per agent; older APIs without agentSeries get one line of all runs.
  const lines = data.agentSeries?.length
    ? data.agentSeries.map((a, i) => ({
        color: SERIES_COLORS[i % SERIES_COLORS.length],
        key: `a${i}`,
        label: a.agent,
        values: a.runs,
      }))
    : [
        {
          color: SERIES_COLORS[0],
          key: 'a0',
          label: one ?? t`All agents`,
          values: data.series.map((s) => s.runs),
        },
      ]
  const rows = data.series.map((s, i) => ({
    at: s.at,
    ...Object.fromEntries(lines.map((l) => [l.key, l.values[i] ?? 0])),
  }))
  const kind = data.agents[0]?.kind

  return (
    <>
      <div className='grid grid-cols-1 gap-3 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]'>
        <Panel
          title={one ? t`Runs ${per}: ${one}` : t`Runs ${per} by agent`}
          actions={
            <button
              aria-pressed={asTable}
              type='button'
              className={cn(
                'rounded-md border border-gray-4 bg-surface px-2 py-0.5 text-12 text-gray-11',
                asTable && 'border-primary-9 bg-primary-3 text-primary-11',
              )}
              onClick={() => setAsTable((v) => !v)}
            >
              {asTable ? t`Chart` : t`Table`}
            </button>
          }
          subtitle={
            one
              ? kind === 'builtin'
                ? t`Built-in agent, ${period}`
                : t`Agent Builder agent, ${period}`
              : t`Every run of every agent, built-in and Agent Builder, ${period}`
          }
        >
          {data.tiles.runs === 0 ? (
            <Empty>{t`No agent runs in this period.`}</Empty>
          ) : asTable ? (
            <div className='max-h-[260px] overflow-auto'>
              <Table>
                <thead>
                  <tr>
                    <Th>{t`Time`}</Th>
                    {lines.map((l) => (
                      <Th key={l.key} right>
                        {l.label}
                      </Th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {data.series.map((s, i) => (
                    <tr className={ROW} key={s.at}>
                      <td className='tabular-nums'>
                        {pointLabel(s.at, data.range)}
                      </td>
                      {lines.map((l) => (
                        <td className={NUM} key={l.key}>
                          {(l.values[i] ?? 0).toLocaleString()}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </Table>
            </div>
          ) : (
            <>
              <ChartLegend
                items={lines.map((l) => ({ color: l.color, label: l.label }))}
                shape='line'
              />
              <LinesChart data={rows} range={data.range} series={lines} />
            </>
          )}
        </Panel>
        <Panel
          title={t`Result of runs, ${period}`}
          subtitle={
            one
              ? t`Finished, sent to a person, or failed, ${per} · ${one}`
              : t`Finished, sent to a person, or failed, ${per}`
          }
        >
          <ChartLegend
            items={[
              { color: COLORS.finished, label: t`Finished` },
              { color: COLORS.review, label: t`Sent for review` },
              { color: COLORS.failed, label: t`Failed` },
            ]}
          />
          {data.tiles.runs === 0 ? (
            <Empty>{t`No agent runs in this period.`}</Empty>
          ) : (
            <StackedBars
              data={data.series}
              range={data.range}
              series={[
                { color: COLORS.finished, key: 'finished', label: t`Finished` },
                {
                  color: COLORS.review,
                  key: 'review',
                  label: t`Sent for review`,
                },
                { color: COLORS.failed, key: 'failed', label: t`Failed` },
              ]}
            />
          )}
        </Panel>
      </div>
      <Panel
        className='mt-3'
        subtitle={t`Click an agent to see its runs in the Audit log`}
        title={t`Agents at a glance`}
      >
        {data.agents.length === 0 ? (
          <Empty>{t`No agent runs in this period.`}</Empty>
        ) : (
          <div className='overflow-auto'>
            <Table>
              <thead>
                <tr>
                  <Th>{t`Agent`}</Th>
                  <Th>{t`Type`}</Th>
                  <Th right>{t`Runs`}</Th>
                  <Th right>{t`Finished`}</Th>
                  <Th right>{t`For review`}</Th>
                  <Th right>{t`Failed`}</Th>
                  <Th right>{t`Avg time`}</Th>
                  <Th right>{t`Credits`}</Th>
                  <Th>{t`Status`}</Th>
                </tr>
              </thead>
              <tbody>
                {data.agents.map((a) => (
                  <tr className={ROW} key={a.agent}>
                    <td>
                      <button
                        className='font-semibold text-primary-11 hover:underline'
                        type='button'
                        onClick={() => onOpen(a.agent)}
                      >
                        {a.agent}
                      </button>
                    </td>
                    <td>
                      <AgentType agent={a} />
                    </td>
                    <td className={NUM}>{a.runs.toLocaleString()}</td>
                    <td className={NUM}>{percent(a.finished, a.runs)}</td>
                    <td className={NUM}>{percent(a.review, a.runs)}</td>
                    <td className={NUM}>{a.failed.toLocaleString()}</td>
                    <td className={NUM}>{formatDuration(a.avgMs) || '-'}</td>
                    <td className={NUM}>{formatCredits(a.credits)}</td>
                    <td>
                      <HealthChip health={agentHealth(a)} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </div>
        )}
      </Panel>
    </>
  )
}

function AgentType({ agent }: { agent: MonitoringAgent }) {
  const { t } = useLingui()
  const version = agent.version
  if (agent.kind === 'builtin') return <>{t`Built-in`}</>
  if (agent.kind === 'builder')
    return (
      <>{agent.version ? t`Agent Builder · ${version}` : t`Agent Builder`}</>
    )
  return <>-</>
}

function Failures({
  data,
  words,
  onOpen,
}: {
  data: MonitoringSnapshot
  words: RangeText
  onOpen: (index: number) => void
}) {
  const { t } = useLingui()
  const { lower: period } = words
  const failed = data.tiles.failed.toLocaleString()
  const shown = data.latestFailures.length
  const one = data.agent
  return (
    <div className='grid grid-cols-1 gap-3 xl:grid-cols-2'>
      <Panel
        title={t`Why runs failed`}
        subtitle={
          one
            ? t`${failed} failed runs, ${period}, grouped by cause · ${one}`
            : t`${failed} failed runs, ${period}, grouped by cause`
        }
      >
        {data.failureCauses.length === 0 ? (
          <Empty>{t`No failed runs in this period`}</Empty>
        ) : (
          <HBars
            color={COLORS.failed}
            items={data.failureCauses.map((c) => ({
              label: causeLabel(c.cause),
              value: c.runs,
            }))}
          />
        )}
      </Panel>
      <Panel
        subtitle={t`${shown} shown, ${period}. Open one to see every step in the Audit log`}
        title={t`Latest failures`}
      >
        <div className='max-h-[250px] overflow-auto'>
          <Table>
            <thead>
              <tr>
                <Th>{t`Time`}</Th>
                <Th>{t`Agent`}</Th>
                <Th>{t`Ticket`}</Th>
                <Th>{t`Workflow / Folder`}</Th>
                <Th>{t`Cause`}</Th>
              </tr>
            </thead>
            <tbody>
              {shown === 0 ? (
                <tr>
                  <td
                    className='p-6 text-center text-13 text-gray-9'
                    colSpan={5}
                  >
                    {t`No failures in this period`}
                  </td>
                </tr>
              ) : (
                data.latestFailures.map((e, i) => (
                  <tr className={ROW} key={e.id}>
                    <td className='whitespace-nowrap tabular-nums'>
                      <When at={e.createdAt} />
                    </td>
                    <td className='whitespace-nowrap'>{e.agent ?? '-'}</td>
                    <td>
                      <button
                        className='text-left font-semibold text-primary-11 hover:underline'
                        type='button'
                        onClick={() => onOpen(i)}
                      >
                        {targetLabel(e) ?? t`Open`}
                      </button>
                    </td>
                    <td className='max-w-[180px]'>
                      <AuditPlace event={e} />
                    </td>
                    <td>{eventTitle(e)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </Table>
        </div>
      </Panel>
    </div>
  )
}

function Overview({
  data,
  environment,
  words,
  onAlerts,
}: {
  data: MonitoringSnapshot
  environment: AuditEnvironment
  words: RangeText
  onAlerts: () => void
}) {
  const { t } = useLingui()
  const { prev } = words
  const { previous: p, series, tiles: n } = data

  // Credits of this month against the month's allowance (Settings › Credits).
  const now = new Date()
  const month = now.getMonth() + 1
  const year = now.getFullYear()
  const credits = useQuery({
    queryKey: ['monitoring', 'credits-master', month, year],
    staleTime: REFRESH_MS,
    queryFn: async () =>
      (await getCreditsMaster({ allocationMonth: month, allocationYear: year }))
        .data,
  })
  // Critical / warning split of the open alerts.
  const alerts = useQuery({
    enabled: data.openAlerts != null,
    queryKey: ['monitoring-alerts', environment],
    refetchInterval: REFRESH_MS,
    staleTime: 30_000,
    queryFn: ({ signal }) => getMonitoringAlerts(environment, signal),
  })
  const open = (alerts.data?.alerts ?? []).filter((a) => a.state === 'open')
  const critical = open.filter((a) => a.severity === 'critical').length

  const vs = t`vs ${prev}`
  const runsChange = change(n.runs, p.runs)
  const finPct = n.runs ? (n.finished / n.runs) * 100 : null
  const prevFinPct = p.runs ? (p.finished / p.runs) * 100 : null
  const finPts =
    finPct != null && prevFinPct != null
      ? Math.round(finPct - prevFinPct)
      : null
  const failDiff = n.failed - p.failed
  const finishedText = n.finished.toLocaleString()
  const runsText = n.runs.toLocaleString()
  const ptsText = Math.abs(finPts ?? 0)
  const monthUsed = formatCredits(credits.data?.overallConsumedCredit ?? 0)
  const monthAllowance = formatCredits(credits.data?.initialCredit ?? 0)
  const openCount = data.openAlerts ?? 0
  const topCause = data.failureCauses[0]
    ? causeLabel(data.failureCauses[0].cause)
    : ''
  const p95Above = (n.p95Ms ?? 0) > P95_TARGET_MS
  const target = `${TARGET_S} s`

  return (
    <div className='grid grid-cols-2 gap-3 lg:grid-cols-3 2xl:grid-cols-6'>
      <Tile
        label={t`Agent runs`}
        spark={series.map((s) => s.runs)}
        value={n.runs.toLocaleString()}
        detail={
          runsChange != null ? (
            <>
              <Delta bad={runsChange < 0} up={runsChange >= 0}>
                {Math.abs(runsChange)}%
              </Delta>{' '}
              {vs}
            </>
          ) : (
            t`No runs in the ${prev}`
          )
        }
      />
      <Tile
        label={t`Finished without help`}
        spark={series.map((s) => (s.runs ? s.finished / s.runs : 0))}
        value={percent(n.finished, n.runs)}
        detail={
          finPts != null ? (
            <>
              <Delta bad={finPts < 0} up={finPts >= 0}>
                {t`${ptsText} pts`}
              </Delta>{' '}
              {vs}
            </>
          ) : (
            t`${finishedText} of ${runsText} runs`
          )
        }
      />
      <Tile
        spark={series.map((s) => s.failed)}
        sparkColor={COLORS.failed}
        value={n.failed.toLocaleString()}
        detail={
          <>
            {failDiff !== 0 ? (
              <Delta bad={failDiff > 0} up={failDiff > 0}>
                {Math.abs(failDiff).toLocaleString()}
              </Delta>
            ) : (
              t`Same as the ${prev}`
            )}
            {n.failed > 0 && topCause ? ` ${t`mostly ${topCause}`}` : ''}
          </>
        }
        label={
          <>
            <Pill tone='crit'>{null}</Pill>
            {t`Failed runs`}
          </>
        }
      />
      <Tile
        label={t`Slowest 5% of runs`}
        spark={series.map((s) => s.p95Ms ?? 0)}
        sparkColor={p95Above ? COLORS.failed : COLORS.primary}
        value={n.p95Ms != null ? formatDuration(n.p95Ms) : '-'}
        detail={
          p95Above ? (
            <span className='font-semibold text-red-11'>{t`above the ${target} target`}</span>
          ) : (
            t`target under ${target}`
          )
        }
      />
      <Tile
        label={t`Credits used by agents`}
        spark={series.map((s) => s.credits)}
        value={formatCredits(n.credits)}
        detail={
          credits.data
            ? t`all AI this month: ${monthUsed} of ${monthAllowance}`
            : null
        }
      />
      {data.openAlerts != null ? (
        <button
          aria-label={t`Open alerts: go to Alerts`}
          className='rounded-xl text-left focus-visible:outline-2 focus-visible:outline-primary-8'
          type='button'
          onClick={onAlerts}
        >
          <Tile
            label={t`Open alerts`}
            value={data.openAlerts.toLocaleString()}
            detail={
              critical > 0 ? (
                <Pill tone='crit'>{t`${critical} critical`}</Pill>
              ) : data.openAlerts > 0 ? (
                <Pill tone='warn'>{t`${openCount} warning`}</Pill>
              ) : (
                <Pill tone='good'>{t`None open`}</Pill>
              )
            }
          />
        </button>
      ) : (
        <Tile
          label={t`Events recorded`}
          spark={series.map((s) => s.events)}
          value={n.events.toLocaleString()}
        />
      )}
    </div>
  )
}

function Performance({
  data,
  words,
}: {
  data: MonitoringSnapshot
  words: RangeText
}) {
  const { t } = useLingui()
  const { per } = words
  const who = data.agent ?? t`All agents`
  const stepsAgent = data.stepsAgent ?? data.agent ?? data.agents[0]?.agent
  const steps = data.steps ?? []
  const points = data.series.map((s) => ({
    at: s.at,
    p95: s.p95Ms != null ? Math.round(s.p95Ms / 100) / 10 : null,
  }))
  const target = `${TARGET_S} s`
  return (
    <div className='grid grid-cols-1 gap-3 xl:grid-cols-2'>
      <Panel
        subtitle={t`Seconds, ${per}. Dashed line is the ${target} target.`}
        title={t`${who}: slowest 5% of runs`}
      >
        {data.tiles.runs === 0 ? (
          <Empty>{t`No agent runs in this period.`}</Empty>
        ) : (
          <TargetLine
            data={points}
            label={t`Slowest 5%`}
            range={data.range}
            target={TARGET_S}
            targetLabel={t`Target ${target}`}
            valueKey='p95'
          />
        )}
      </Panel>
      <Panel
        subtitle={
          data.agent
            ? t`Average seconds per step`
            : t`Average seconds per step (busiest agent; pick an agent above to see its steps)`
        }
        title={
          stepsAgent
            ? t`Where the time goes: ${stepsAgent}`
            : t`Where the time goes`
        }
      >
        {steps.length === 0 ? (
          <Empty>{t`No step times recorded in this period.`}</Empty>
        ) : (
          <HBars
            format={(v) => `${v.toFixed(1)} s`}
            items={steps.map((s) => ({
              label: s.name,
              value: (s.avgMs ?? 0) / 1000,
            }))}
          />
        )}
      </Panel>
    </div>
  )
}

function Section({
  children,
  id,
  note,
  title,
}: {
  children: ReactNode
  id: MonitoringSection
  note?: ReactNode
  title: string
}) {
  return (
    <section
      className='mb-6 scroll-mt-4'
      data-section={id}
      id={`monitoring-${id}`}
    >
      <SectionHeading note={note}>{title}</SectionHeading>
      {children}
    </section>
  )
}

function Systems({ data }: { data: MonitoringSnapshot }) {
  const { t } = useLingui()
  const allAgents = data.agents.map((a) => a.agent)
  const usedBy = (agents: string[]) =>
    agents.length === 0
      ? '-'
      : allAgents.length > 1 && allAgents.every((a) => agents.includes(a))
        ? t`All agents`
        : agents.join(', ')
  return (
    <Panel className='overflow-auto'>
      {data.systems.length === 0 ? (
        <EmptyState
          description={t`Calls to connected systems show here once integrations record them.`}
          icon='lucide:plug'
          title={t`No calls to connected systems in this period`}
        />
      ) : (
        <Table>
          <thead>
            <tr>
              <Th>{t`System`}</Th>
              <Th>{t`Used by`}</Th>
              <Th right>{t`Calls`}</Th>
              <Th right>{t`Avg time`}</Th>
              <Th right>{t`Slowest 5%`}</Th>
              <Th>{t`Failed calls`}</Th>
              <Th>{t`Status`}</Th>
            </tr>
          </thead>
          <tbody>
            {data.systems.map((s) => (
              <tr className={ROW} key={s.system}>
                <td>{s.system}</td>
                <td>{usedBy(s.agents ?? [])}</td>
                <td className={NUM}>{s.calls.toLocaleString()}</td>
                <td className={NUM}>{formatDuration(s.avgMs) || '-'}</td>
                <td className={NUM}>{formatDuration(s.p95Ms) || '-'}</td>
                <td>
                  <div className='flex items-center gap-2'>
                    <span
                      className='h-2 rounded bg-red-9'
                      style={{
                        width: `${Math.max(2, Math.min(70, s.failed * 2))}px`,
                      }}
                    />
                    <span className='tabular-nums'>
                      {s.failed.toLocaleString()}
                      {s.failed > 0 ? ` (${percent(s.failed, s.calls)})` : ''}
                    </span>
                  </div>
                </td>
                <td>
                  <HealthChip health={systemHealth(s)} />
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </Panel>
  )
}

// ---------------------------------------------------------------- bits

const ROW =
  '[&>td]:border-b [&>td]:border-gray-3 [&>td]:px-2.5 [&>td]:py-2 [&>td]:text-[12.5px] [&>td]:text-gray-12 hover:[&>td]:bg-gray-2'
const NUM = 'text-right tabular-nums'

export function HealthChip({ health }: { health: Health }) {
  const { t } = useLingui()
  const label: Record<Health, string> = {
    failing: t`Failing`,
    healthy: t`Healthy`,
    idle: t`No runs`,
    watch: t`Needs a look`,
  }
  const tone = {
    failing: 'crit',
    healthy: 'good',
    idle: 'idle',
    watch: 'warn',
  } as const
  return <Pill tone={tone[health]}>{label[health]}</Pill>
}

function Empty({ children }: { children: ReactNode }) {
  return <p className='p-6 text-center text-13 text-gray-9'>{children}</p>
}

/** Soft status pill of the design (Healthy, SAP slow, 1 critical …). */
function Pill({
  children,
  tone,
}: {
  children: ReactNode
  tone: 'crit' | 'good' | 'idle' | 'warn'
}) {
  const cls = {
    crit: HEALTH_CLASS.failing,
    good: HEALTH_CLASS.healthy,
    idle: HEALTH_CLASS.idle,
    warn: HEALTH_CLASS.watch,
  }[tone]
  const icon = {
    crit: 'lucide:circle-alert',
    good: 'lucide:check',
    idle: 'lucide:circle-dashed',
    warn: 'lucide:triangle-alert',
  }[tone]
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-full text-12 font-semibold whitespace-nowrap',
        children == null ? 'px-[5px] py-px' : 'px-2 py-px',
        cls,
      )}
    >
      <Icon icon={icon} width={12} />
      {children}
    </span>
  )
}

function Th({ children, right }: { children: ReactNode; right?: boolean }) {
  return (
    <th
      className={cn(
        'sticky top-0 z-[1] border-b border-gray-3 bg-gray-2 px-2.5 py-2 text-12 font-semibold whitespace-nowrap text-gray-10',
        right ? 'text-right' : 'text-left',
      )}
    >
      {children}
    </th>
  )
}

/** "Today 11:14", otherwise date and time. */
function When({ at }: { at: string }) {
  const { t } = useLingui()
  const d = new Date(at)
  if (d.toDateString() === new Date().toDateString()) {
    const time = formatDatetime(at, 'HH:mm')
    return <>{t`Today ${time}`}</>
  }
  return <>{formatDatetime(at, 'DD-MMM HH:mm')}</>
}
