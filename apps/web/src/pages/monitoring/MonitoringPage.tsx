import { Icon } from '@iconify/react'
import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useMemo, useState } from 'react'
import {
  type AuditEnvironment,
  type AuditStatus,
  getAuditStatus,
} from '@/api/v6/auditLogs'
import {
  getMonitoring,
  type MonitoringAgent,
  type MonitoringRange,
  type MonitoringSnapshot,
} from '@/api/v6/monitoring'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import EmptyState from '@/components/base/EmptyState'
import InputSelect from '@/components/base/inputs/InputSelect'
import Table from '@/components/base/table/Table'
import Tab from '@/components/base/tabs/Tab'
import Tabs from '@/components/base/tabs/Tabs'
import AuditEventDialog, {
  ResultChip,
} from '@/pages/settings/components/audit-logs/AuditEventDialog'
import {
  eventTitle,
  eventTone,
  formatDuration,
  targetLabel,
} from '@/pages/settings/components/audit-logs/auditLabels'
import SettingsPageHeader from '@/pages/settings/components/SettingsPageHeader'
import cn from '@/utils/cn'
import { formatDatetime } from '@/utils/dayjs'
import { AlertsSection } from './MonitoringAlerts'
import { AreaLine, BarList, Panel, StackedBars, Tile } from './MonitoringCharts'
import {
  agentHealth,
  change,
  COLORS,
  formatCredits,
  type Health,
  HEALTH_CLASS,
  P95_TARGET_MS,
  percent,
  systemHealth,
} from './monitoringFormat'

export type MonitoringSection =
  | 'overview'
  | 'agents'
  | 'failures'
  | 'performance'
  | 'systems'
  | 'activity'
  | 'alerts'

const REFRESH_MS = 5 * 60_000

/**
 * How the platform and every AI agent are running: volume, failures, speed, connected systems and sign-ins, from the
 * customer's log database. Refreshes every 5 minutes. A failed run opens the same popup as Audit & Logs.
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
  const [runsAsTable, setRunsAsTable] = useState(false)
  const [openFailure, setOpenFailure] = useState<number | null>(null)

  const query = { agent: agent || undefined, environment, range }
  const snapshot = useQuery({
    queryKey: ['monitoring', query],
    refetchInterval: REFRESH_MS,
    staleTime: 60_000,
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

  const rangeLabels: Record<MonitoringRange, string> = {
    '1h': t`Last hour`,
    '7d': t`7 days`,
    '24h': t`24 hours`,
    '30d': t`30 days`,
  }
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

  const agentOptions = useMemo(
    () => [
      { id: '', name: t`All agents`, value: '' },
      ...[...status.agents]
        .sort(
          (a, b) =>
            Number(b.kind === 'builtin') - Number(a.kind === 'builtin') ||
            a.name.localeCompare(b.name),
        )
        .map((a) => ({ id: a.name, name: a.name, value: a.name })),
    ],
    [status.agents, t],
  )
  const envOptions = [
    { id: 'app', name: t`App`, value: 'app' },
    { id: 'sandbox', name: t`Sandbox`, value: 'sandbox' },
  ]

  return (
    <main className='flex h-full min-h-0 flex-col overflow-hidden bg-[var(--surface)]'>
      <SettingsPageHeader
        title={t`Live Monitoring`}
        actions={
          <div className='flex items-center gap-2'>
            <Button
              color='gray'
              icon='lucide:scroll-text'
              label={t`Open Audit & Logs`}
              size='md'
              variant='outline'
              onClick={() => openAuditLogs()}
            />
            <IconButton
              ariaLabel={t`Refresh`}
              color='gray'
              disabled={snapshot.isFetching}
              icon='lucide:refresh-cw'
              loading={snapshot.isFetching}
              size='md'
              tooltip={t`Refresh`}
              variant='outline'
              onClick={() => void snapshot.refetch()}
            />
          </div>
        }
        leading={
          <p className='text-13 text-gray-10'>
            {t`How the platform and every AI agent are running: volume, failures, speed, connected systems and sign-ins.`}
          </p>
        }
      />

      <div className='flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-4'>
        <div className='flex flex-wrap items-center justify-between gap-3'>
          <div className='flex flex-wrap items-center gap-2'>
            <div
              aria-label={t`Time range`}
              className='inline-flex rounded-lg border border-gray-4 p-0.5'
              role='group'
            >
              {(Object.keys(rangeLabels) as MonitoringRange[]).map((r) => (
                <button
                  aria-pressed={range === r}
                  key={r}
                  type='button'
                  className={cn(
                    'rounded-md px-3 py-1 text-12 font-medium text-gray-11 hover:bg-gray-2',
                    range === r &&
                      'bg-primary-3 text-primary-11 hover:bg-primary-3',
                  )}
                  onClick={() => setRange(r)}
                >
                  {rangeLabels[r]}
                </button>
              ))}
            </div>
            <div className='w-[200px]'>
              <InputSelect
                options={agentOptions}
                placeholder={t`All agents`}
                value={
                  agentOptions.find((o) => o.value === agent) ?? agentOptions[0]
                }
                onChange={(o) => setAgent(String(o?.value ?? ''))}
              />
            </div>
            <div className='w-[130px]'>
              <InputSelect
                options={envOptions}
                value={
                  envOptions.find((o) => o.value === environment) ??
                  envOptions[0]
                }
                onChange={(o) =>
                  setEnvironment((o?.value as AuditEnvironment) || 'app')
                }
              />
            </div>
          </div>
          <span className='text-12 text-gray-9'>
            {snapshot.dataUpdatedAt
              ? t`Updated ${updatedAt} · refreshes every 5 min`
              : ''}
          </span>
        </div>

        <Tabs
          value={section}
          onChange={(v) => v && setSection(v as MonitoringSection)}
        >
          {sections.map((s) => (
            <Tab icon={s.icon} key={s.id} label={s.label} value={s.id} />
          ))}
        </Tabs>

        {section === 'alerts' ? (
          <AlertsSection
            agents={agentOptions.slice(1).map((o) => o.value)}
            environment={environment}
          />
        ) : snapshot.isLoading ? (
          <div className='py-16 text-center text-13 text-gray-9'>{t`Loading…`}</div>
        ) : snapshot.isError || !data ? (
          <div className='py-16 text-center text-13 text-red-11'>{t`Live Monitoring could not be loaded. Try again.`}</div>
        ) : (
          <>
            {section === 'overview' ? (
              <Overview
                data={data}
                runsAsTable={runsAsTable}
                onAgent={(name) => setAgent(name)}
                onAlerts={() => setSection('alerts')}
                onRunsAsTable={setRunsAsTable}
              />
            ) : null}
            {section === 'agents' ? (
              <AgentsTable agents={data.agents} onOpen={openAuditLogs} />
            ) : null}
            {section === 'failures' ? (
              <Failures data={data} onOpen={setOpenFailure} />
            ) : null}
            {section === 'performance' ? <Performance data={data} /> : null}
            {section === 'systems' ? <Systems data={data} /> : null}
            {section === 'activity' ? <Activity data={data} /> : null}
          </>
        )}
      </div>

      <AuditEventDialog
        environment={environment}
        events={data?.latestFailures ?? []}
        index={openFailure}
        onClose={() => setOpenFailure(null)}
        onIndexChange={setOpenFailure}
      />
    </main>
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

function Activity({ data }: { data: MonitoringSnapshot }) {
  const { t } = useLingui()
  const categoryLabels: Record<string, string> = {
    access: t`Roles & access`,
    agent: t`AI agents`,
    billing: t`Credits & billing`,
    connector: t`Integrations`,
    data: t`Data changes`,
    sign_in: t`Sign-in`,
    system: t`System`,
    users: t`Users`,
    workflow: t`Workflows & requests`,
    settings: t`Settings`,
  }
  const ok = data.signIns.reduce((s, p) => s + p.succeeded, 0)
  const failed = data.signIns.reduce((s, p) => s + p.failed, 0)
  const okText = ok.toLocaleString()
  const failedText = failed.toLocaleString()
  return (
    <div className='grid grid-cols-1 gap-3 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]'>
      <Panel
        subtitle={t`${okText} successful, ${failedText} failed.`}
        title={t`Sign-ins`}
      >
        {ok + failed === 0 ? (
          <p className='py-10 text-center text-13 text-gray-9'>{t`No sign-ins in this period.`}</p>
        ) : (
          <StackedBars
            data={data.signIns}
            range={data.range}
            series={[
              {
                color: COLORS.finished,
                key: 'succeeded',
                label: t`Successful`,
              },
              { color: COLORS.failed, key: 'failed', label: t`Failed` },
            ]}
          />
        )}
      </Panel>
      <Panel title={t`Audit events by category`}>
        {data.categories.length === 0 ? (
          <p className='py-6 text-center text-13 text-gray-9'>{t`No events in this period.`}</p>
        ) : (
          <BarList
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

/** "120 runs · 3% failed · 4.2 s avg" under an agent's name. */
function AgentLine({ agent }: { agent: MonitoringAgent }) {
  const { t } = useLingui()
  const runs = agent.runs.toLocaleString()
  const failed = percent(agent.failed, agent.runs)
  const avg = formatDuration(agent.avgMs) || '-'
  return <>{t`${runs} runs · ${failed} failed · ${avg} avg`}</>
}

function AgentsGrid({
  agents,
  onOpen,
}: {
  agents: MonitoringAgent[]
  onOpen: (name: string) => void
}) {
  const { t } = useLingui()
  if (agents.length === 0)
    return (
      <p className='py-6 text-center text-13 text-gray-9'>{t`No agent runs in this period.`}</p>
    )
  return (
    <div className='grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-3'>
      {agents.map((a) => (
        <button
          className='flex items-center justify-between gap-3 rounded-lg border border-gray-3 px-3 py-2 text-left hover:bg-gray-2'
          key={a.agent}
          type='button'
          onClick={() => onOpen(a.agent)}
        >
          <div className='min-w-0'>
            <div className='truncate text-13 font-semibold text-gray-13'>
              {a.agent}
            </div>
            <div className='text-12 text-gray-10'>
              <AgentLine agent={a} />
            </div>
          </div>
          <HealthChip health={agentHealth(a)} />
        </button>
      ))}
    </div>
  )
}

function AgentsTable({
  agents,
  onOpen,
}: {
  agents: MonitoringAgent[]
  onOpen: (name: string) => void
}) {
  const { t } = useLingui()
  return (
    <Panel
      subtitle={t`Click an agent to see its runs in Audit & Logs.`}
      title={t`AI agents`}
    >
      {agents.length === 0 ? (
        <p className='py-6 text-center text-13 text-gray-9'>{t`No agent runs in this period.`}</p>
      ) : (
        <div className='overflow-auto rounded-[10px] border border-gray-3'>
          <Table>
            <thead>
              <tr>
                {[
                  t`Agent`,
                  t`Type`,
                  t`Runs`,
                  t`Finished`,
                  t`For review`,
                  t`Failed`,
                  t`Avg time`,
                  t`Credits`,
                  t`Status`,
                ].map((h) => (
                  <Th key={h}>{h}</Th>
                ))}
              </tr>
            </thead>
            <tbody>
              {agents.map((a) => (
                <tr
                  className={cn(ROW, 'cursor-pointer')}
                  key={a.agent}
                  onClick={() => onOpen(a.agent)}
                >
                  <td className='font-semibold text-gray-13'>{a.agent}</td>
                  <td className='text-gray-10'>
                    {a.kind === 'builtin'
                      ? t`Built-in`
                      : a.kind === 'builder'
                        ? t`Agent Builder`
                        : '-'}
                  </td>
                  <td>{a.runs.toLocaleString()}</td>
                  <td>{a.finished.toLocaleString()}</td>
                  <td>{a.review.toLocaleString()}</td>
                  <td className={cn(a.failed > 0 && 'text-red-11')}>
                    {a.failed.toLocaleString()}
                  </td>
                  <td>{formatDuration(a.avgMs) || '-'}</td>
                  <td>{formatCredits(a.credits)}</td>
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
  )
}

function Failures({
  data,
  onOpen,
}: {
  data: MonitoringSnapshot
  onOpen: (index: number) => void
}) {
  const { t } = useLingui()
  return (
    <div className='grid grid-cols-1 gap-3 xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]'>
      <Panel
        subtitle={t`Error code or reason of each failed run.`}
        title={t`Why runs failed`}
      >
        {data.failureCauses.length === 0 ? (
          <p className='py-6 text-center text-13 text-gray-9'>{t`No failed runs in this period.`}</p>
        ) : (
          <BarList
            color={COLORS.failed}
            items={data.failureCauses.map((c) => ({
              label: c.cause,
              value: c.runs,
            }))}
          />
        )}
      </Panel>
      <Panel
        subtitle={t`Click one to see what the agent did, step by step.`}
        title={t`Latest failures`}
      >
        {data.latestFailures.length === 0 ? (
          <p className='py-6 text-center text-13 text-gray-9'>{t`No failed runs in this period.`}</p>
        ) : (
          <div className='overflow-auto rounded-[10px] border border-gray-3'>
            <Table>
              <thead>
                <tr>
                  {[t`Time`, t`Agent`, t`On`, t`What happened`].map((h) => (
                    <Th key={h}>{h}</Th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.latestFailures.map((e, i) => (
                  <tr
                    className={cn(ROW, 'cursor-pointer')}
                    key={e.id}
                    onClick={() => onOpen(i)}
                  >
                    <td className='text-12 whitespace-nowrap text-gray-10'>
                      {formatDatetime(e.createdAt, 'datetime')}
                    </td>
                    <td className='whitespace-nowrap'>{e.agent ?? '-'}</td>
                    <td className='max-w-[180px]'>
                      <span className='block truncate'>
                        {targetLabel(e) ?? '-'}
                      </span>
                      {e.place ? (
                        <span className='block truncate text-12 text-gray-9'>
                          {e.place}
                        </span>
                      ) : null}
                    </td>
                    <td className='max-w-[360px]'>
                      <div className='flex items-center gap-2'>
                        <ResultChip result={e.result} tone={eventTone(e)} />
                        <span className='truncate'>{eventTitle(e)}</span>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </div>
        )}
      </Panel>
    </div>
  )
}

function Overview({
  data,
  runsAsTable,
  onAgent,
  onAlerts,
  onRunsAsTable,
}: {
  data: MonitoringSnapshot
  runsAsTable: boolean
  onAgent: (name: string) => void
  onAlerts: () => void
  onRunsAsTable: (v: boolean) => void
}) {
  const { t } = useLingui()
  const { previous: p, series, tiles: n } = data
  const p95Bad = (n.p95Ms ?? 0) > P95_TARGET_MS
  const finishedText = n.finished.toLocaleString()
  const runsText = n.runs.toLocaleString()
  const failedShare = percent(n.failed, n.runs)
  const target = formatDuration(P95_TARGET_MS)
  return (
    <div className='flex flex-col gap-3'>
      <div className='grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6'>
        <Tile
          change={change(n.runs, p.runs)}
          icon='lucide:sparkles'
          label={t`Agent runs`}
          spark={series.map((s) => s.runs)}
          value={n.runs.toLocaleString()}
        />
        <Tile
          hint={t`${finishedText} of ${runsText} runs`}
          icon='lucide:circle-check'
          label={t`Finished without help`}
          spark={series.map((s) => s.finished)}
          value={percent(n.finished, n.runs)}
        />
        <Tile
          change={change(n.failed, p.failed)}
          hint={n.runs ? t`${failedShare} of runs` : undefined}
          icon='lucide:circle-x'
          label={t`Failed runs`}
          spark={series.map((s) => s.failed)}
          tone={n.failed > 0 ? 'bad' : 'default'}
          value={n.failed.toLocaleString()}
          riseIsBad
        />
        <Tile
          hint={t`Target ${target}`}
          icon='lucide:timer'
          label={t`Slowest 5% of runs`}
          tone={p95Bad ? 'warn' : 'default'}
          value={n.p95Ms != null ? formatDuration(n.p95Ms) : '-'}
        />
        <Tile
          change={change(n.credits, p.credits)}
          icon='lucide:coins'
          label={t`Credits used`}
          spark={series.map((s) => s.credits)}
          value={formatCredits(n.credits)}
          riseIsBad
        />
        {data.openAlerts != null ? (
          <button
            aria-label={t`Open alerts: go to Alerts`}
            className='rounded-[10px] text-left focus-visible:outline-2 focus-visible:outline-primary-8'
            type='button'
            onClick={onAlerts}
          >
            <Tile
              hint={t`See Alerts`}
              icon='lucide:bell'
              label={t`Open alerts`}
              tone={data.openAlerts > 0 ? 'bad' : 'default'}
              value={data.openAlerts.toLocaleString()}
            />
          </button>
        ) : (
          <Tile
            change={change(n.events, p.events)}
            icon='lucide:list'
            label={t`Events recorded`}
            spark={series.map((s) => s.events)}
            value={n.events.toLocaleString()}
          />
        )}
      </div>

      <Panel
        subtitle={t`Finished, sent for review and failed runs over time.`}
        title={t`Agent runs`}
        actions={
          <div
            className='inline-flex rounded-lg border border-gray-4 p-0.5'
            role='group'
          >
            {[
              { id: false, label: t`Chart` },
              { id: true, label: t`Table` },
            ].map((o) => (
              <button
                aria-pressed={runsAsTable === o.id}
                key={String(o.id)}
                type='button'
                className={cn(
                  'rounded-md px-2.5 py-0.5 text-12 text-gray-11',
                  runsAsTable === o.id && 'bg-gray-3 font-medium text-gray-13',
                )}
                onClick={() => onRunsAsTable(o.id)}
              >
                {o.label}
              </button>
            ))}
          </div>
        }
      >
        {n.runs === 0 ? (
          <p className='py-10 text-center text-13 text-gray-9'>{t`No agent runs in this period.`}</p>
        ) : runsAsTable ? (
          <RunsTable data={data} />
        ) : (
          <StackedBars
            data={series}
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

      <Panel
        subtitle={t`Click an agent to see only its numbers.`}
        title={t`Agents at a glance`}
      >
        <AgentsGrid agents={data.agents} onOpen={onAgent} />
      </Panel>
    </div>
  )
}

function Performance({ data }: { data: MonitoringSnapshot }) {
  const { t } = useLingui()
  const target = formatDuration(P95_TARGET_MS)
  return (
    <div className='flex flex-col gap-3'>
      <Panel
        subtitle={t`Average time of a run, from start to finish.`}
        title={t`Run time`}
      >
        {data.tiles.runs === 0 ? (
          <p className='py-10 text-center text-13 text-gray-9'>{t`No agent runs in this period.`}</p>
        ) : (
          <AreaLine
            data={data.series}
            format={(v) => formatDuration(Math.round(v))}
            label={t`Average time`}
            range={data.range}
            valueKey='avgMs'
          />
        )}
      </Panel>
      <Panel
        subtitle={t`Target for the slowest 5%: ${target}.`}
        title={t`Speed by agent`}
      >
        {data.agents.length === 0 ? (
          <p className='py-6 text-center text-13 text-gray-9'>{t`No agent runs in this period.`}</p>
        ) : (
          <div className='overflow-auto rounded-[10px] border border-gray-3'>
            <Table>
              <thead>
                <tr>
                  {[
                    t`Agent`,
                    t`Runs`,
                    t`Avg time`,
                    t`Slowest 5%`,
                    t`Slowest run`,
                  ].map((h) => (
                    <Th key={h}>{h}</Th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.agents.map((a) => (
                  <tr className={ROW} key={a.agent}>
                    <td className='font-semibold text-gray-13'>{a.agent}</td>
                    <td>{a.runs.toLocaleString()}</td>
                    <td>{formatDuration(a.avgMs) || '-'}</td>
                    <td
                      className={cn(
                        (a.p95Ms ?? 0) > P95_TARGET_MS &&
                          'font-semibold text-orange-11',
                      )}
                    >
                      {formatDuration(a.p95Ms) || '-'}
                    </td>
                    <td>{formatDuration(a.slowestMs) || '-'}</td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </div>
        )}
      </Panel>
    </div>
  )
}

function RunsTable({ data }: { data: MonitoringSnapshot }) {
  const { t } = useLingui()
  const rows = data.series.filter((s) => s.runs > 0).reverse()
  return (
    <div className='max-h-[260px] overflow-auto rounded-[10px] border border-gray-3'>
      <Table>
        <thead>
          <tr>
            {[
              t`Time`,
              t`Runs`,
              t`Finished`,
              t`For review`,
              t`Failed`,
              t`Avg time`,
            ].map((h) => (
              <Th key={h}>{h}</Th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((s) => (
            <tr className={ROW} key={s.at}>
              <td className='whitespace-nowrap'>
                {formatDatetime(s.at, 'datetime')}
              </td>
              <td>{s.runs.toLocaleString()}</td>
              <td>{s.finished.toLocaleString()}</td>
              <td>{s.review.toLocaleString()}</td>
              <td className={cn(s.failed > 0 && 'text-red-11')}>
                {s.failed.toLocaleString()}
              </td>
              <td>{formatDuration(s.avgMs) || '-'}</td>
            </tr>
          ))}
        </tbody>
      </Table>
    </div>
  )
}

// ---------------------------------------------------------------- bits

function Systems({ data }: { data: MonitoringSnapshot }) {
  const { t } = useLingui()
  return (
    <Panel
      subtitle={t`Calls to integrations such as ERP, accounting and email, from the Integrations events.`}
      title={t`Connected systems`}
    >
      {data.systems.length === 0 ? (
        <EmptyState
          description={t`Calls to connected systems show here once integrations record them.`}
          icon='lucide:plug'
          title={t`No calls to connected systems in this period`}
        />
      ) : (
        <div className='overflow-auto rounded-[10px] border border-gray-3'>
          <Table>
            <thead>
              <tr>
                {[
                  t`System`,
                  t`Calls`,
                  t`Avg time`,
                  t`Slowest 5%`,
                  t`Failed calls`,
                  t`Status`,
                ].map((h) => (
                  <Th key={h}>{h}</Th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.systems.map((s) => (
                <tr className={ROW} key={s.system}>
                  <td className='font-semibold text-gray-13'>{s.system}</td>
                  <td>{s.calls.toLocaleString()}</td>
                  <td>{formatDuration(s.avgMs) || '-'}</td>
                  <td>{formatDuration(s.p95Ms) || '-'}</td>
                  <td className={cn(s.failed > 0 && 'text-red-11')}>
                    {s.failed.toLocaleString()}
                    {s.failed > 0 ? (
                      <span className='ml-1 text-gray-9'>
                        ({percent(s.failed, s.calls)})
                      </span>
                    ) : null}
                  </td>
                  <td>
                    <HealthChip health={systemHealth(s)} />
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
      )}
    </Panel>
  )
}

const ROW =
  '[&>td]:border-b [&>td]:border-gray-3 [&>td]:px-3 [&>td]:py-2 [&>td]:text-13 hover:[&>td]:bg-gray-2'

export function HealthChip({ health }: { health: Health }) {
  const { t } = useLingui()
  const label: Record<Health, string> = {
    failing: t`Failing`,
    healthy: t`Healthy`,
    idle: t`No runs`,
    watch: t`Needs a look`,
  }
  const icon: Record<Health, string> = {
    failing: 'lucide:circle-x',
    healthy: 'lucide:circle-check',
    idle: 'lucide:circle-dashed',
    watch: 'lucide:triangle-alert',
  }
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-11 font-medium whitespace-nowrap',
        HEALTH_CLASS[health],
      )}
    >
      <Icon icon={icon[health]} width={12} />
      {label[health]}
    </span>
  )
}

function Th({ children }: { children: string }) {
  return (
    <th className='sticky top-0 z-[1] border-b border-gray-3 bg-gray-2 px-3 py-2 text-left text-12 font-semibold whitespace-nowrap text-gray-10'>
      {children}
    </th>
  )
}
