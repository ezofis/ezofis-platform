import { Icon } from '@iconify/react'
import { useLingui } from '@lingui/react/macro'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { isAxiosError } from 'axios'
import { useState } from 'react'
import type { AuditEnvironment } from '@/api/v6/auditLogs'
import {
  acknowledgeAlert,
  type AlertMetric,
  type AlertRow,
  type AlertRule,
  type AlertRuleInput,
  type AlertSeverity,
  deleteAlertRule,
  getMonitoringAlerts,
  saveAlertRule,
  testAlertRule,
} from '@/api/v6/monitoring'
import Button from '@/components/base/button/Button'
import ConfirmDialog from '@/components/base/ConfirmDialog'
import EmptyState from '@/components/base/EmptyState'
import InputNumber from '@/components/base/inputs/InputNumber'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputSwitch from '@/components/base/inputs/InputSwitch'
import InputText from '@/components/base/inputs/InputText'
import InputTextarea from '@/components/base/inputs/InputTextarea'
import Modal from '@/components/base/Modal'
import Table from '@/components/base/table/Table'
import showToast from '@/components/base/toast/showToast'
import cn from '@/utils/cn'
import { formatDatetime } from '@/utils/dayjs'
import { Panel } from './MonitoringCharts'
import {
  ALERT_WINDOWS,
  formatAlertValue,
  RUN_METRICS,
} from './monitoringFormat'

const REFRESH_MS = 5 * 60_000

/**
 * Monitoring › Alerts: what fired (open first) and the admins' alert rules. The alert job checks every rule every
 * 5 minutes and emails / posts to Teams once per alert.
 */
export function AlertsSection({
  agents,
  environment,
}: {
  agents: string[]
  environment: AuditEnvironment
}) {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const [editing, setEditing] = useState<AlertRule | 'new' | null>(null)
  const [deleting, setDeleting] = useState<AlertRule | null>(null)

  const view = useQuery({
    queryKey: ['monitoring-alerts', environment],
    refetchInterval: REFRESH_MS,
    staleTime: 30_000,
    queryFn: ({ signal }) => getMonitoringAlerts(environment, signal),
  })
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['monitoring-alerts'] })
    void queryClient.invalidateQueries({ queryKey: ['monitoring'] })
  }

  const acknowledge = useMutation({
    mutationFn: (id: string) => acknowledgeAlert(id, environment),
    onError: (e) =>
      showToast({
        message: errorText(e, t`The alert could not be updated. Try again.`),
        variant: 'error',
      }),
    onSuccess: refresh,
  })
  const remove = useMutation({
    mutationFn: (id: string) => deleteAlertRule(id, environment),
    onError: (e) =>
      showToast({
        message: errorText(e, t`The rule could not be deleted. Try again.`),
        variant: 'error',
      }),
    onSuccess: () => {
      setDeleting(null)
      refresh()
    },
  })
  const test = useMutation({
    mutationFn: (id: string) => testAlertRule(id, environment),
    onError: (e) =>
      showToast({
        message: errorText(e, t`The test message could not be sent.`),
        variant: 'error',
      }),
    onSuccess: (sent) => {
      const failed = sent.filter((n) => !n.ok).length
      const count = sent.length
      showToast(
        failed === 0
          ? { message: t`Test message sent (${count}).`, variant: 'success' }
          : {
              message: t`Some test messages did not go out (${failed} of ${count}). Check the addresses and the Teams link.`,
              variant: 'warning',
            },
      )
    },
  })

  if (view.isLoading)
    return (
      <div className='py-16 text-center text-13 text-gray-9'>{t`Loading…`}</div>
    )
  if (view.isError || !view.data)
    return (
      <div className='py-16 text-center text-13 text-red-11'>{t`Alerts could not be loaded. Try again.`}</div>
    )
  if (!view.data.ready)
    return (
      <div className='flex justify-center py-12'>
        <EmptyState
          description={t`This account's log database does not have the alert tables yet. Ask EZOFIS support to run the alerts update.`}
          icon='lucide:bell-off'
          title={t`Alerts are not set up yet`}
        />
      </div>
    )

  const { alerts, rules } = view.data
  const deletingName = deleting?.name ?? ''
  return (
    <div className='flex flex-col gap-3'>
      <Panel
        subtitle={t`Checked every 5 minutes. An alert stays open until its value is back under the threshold.`}
        title={t`Alerts`}
      >
        {alerts.length === 0 ? (
          <p className='py-6 text-center text-13 text-gray-9'>
            {rules.length === 0
              ? t`No alerts yet. Add a rule below to be told when something goes wrong.`
              : t`No alerts. Everything is within your rules.`}
          </p>
        ) : (
          <AlertsTable
            acknowledging={acknowledge.isPending ? acknowledge.variables : null}
            alerts={alerts}
            onAcknowledge={(id) => acknowledge.mutate(id)}
          />
        )}
      </Panel>

      <Panel
        subtitle={t`Who is told, and when. Rules apply to this environment only.`}
        title={t`Alert rules`}
        actions={
          <Button
            icon='lucide:plus'
            label={t`New rule`}
            size='sm'
            onClick={() => setEditing('new')}
          />
        }
      >
        {rules.length === 0 ? (
          <p className='py-6 text-center text-13 text-gray-9'>{t`No alert rules yet.`}</p>
        ) : (
          <RulesTable
            rules={rules}
            testing={test.isPending ? test.variables : null}
            onDelete={setDeleting}
            onEdit={setEditing}
            onTest={(id) => test.mutate(id)}
          />
        )}
      </Panel>

      {editing ? (
        <RuleDialog
          agents={agents}
          environment={environment}
          rule={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null)
            refresh()
          }}
        />
      ) : null}
      <ConfirmDialog
        confirmLabel={t`Delete`}
        description={t`"${deletingName}" stops alerting. Alerts it already fired stay in the list.`}
        isConfirming={remove.isPending}
        opened={deleting != null}
        title={t`Delete this rule?`}
        variant='danger'
        onCancel={() => setDeleting(null)}
        onConfirm={() => deleting && remove.mutate(deleting.id)}
      />
    </div>
  )
}

/** New or changed rule. The Teams link is never shown again once saved: leave it empty to keep it. */
export function RuleDialog({
  agents,
  environment,
  rule,
  onClose,
  onSaved,
}: {
  agents: string[]
  environment: AuditEnvironment
  rule: AlertRule | null
  onClose: () => void
  onSaved: () => void
}) {
  const { t } = useLingui()
  const labels = useLabels()
  const [name, setName] = useState(rule?.name ?? '')
  const [metric, setMetric] = useState<AlertMetric>(
    rule?.metric ?? 'failed_runs',
  )
  const [agent, setAgent] = useState(rule?.agent ?? '')
  const [threshold, setThreshold] = useState<number | string>(
    rule?.threshold ?? 5,
  )
  const [windowMinutes, setWindowMinutes] = useState(rule?.windowMinutes ?? 60)
  const [severity, setSeverity] = useState<AlertSeverity>(
    rule?.severity ?? 'warning',
  )
  const [emails, setEmails] = useState((rule?.notifyEmails ?? []).join('\n'))
  const [teams, setTeams] = useState('')
  const [removeTeams, setRemoveTeams] = useState(false)
  const [enabled, setEnabled] = useState(rule?.enabled ?? true)
  const [error, setError] = useState('')

  const save = useMutation({
    mutationFn: (input: AlertRuleInput) =>
      saveAlertRule(rule?.id ?? null, input),
    onError: (e) =>
      setError(errorText(e, t`The rule could not be saved. Try again.`)),
    onSuccess: onSaved,
  })

  const runMetric = RUN_METRICS.includes(metric)
  const metricOptions = (Object.keys(labels.metric) as AlertMetric[]).map(
    (m) => ({
      id: m,
      name: labels.metric[m],
      value: m,
    }),
  )
  const agentOptions = [
    { id: '', name: t`All agents`, value: '' },
    ...agents.map((a) => ({ id: a, name: a, value: a })),
  ]
  const windowOptions = ALERT_WINDOWS.map((w) => ({
    id: String(w),
    name: labels.window[w],
    value: String(w),
  }))
  const severityOptions = [
    { id: 'warning', name: t`Warning`, value: 'warning' },
    { id: 'critical', name: t`Critical`, value: 'critical' },
  ]

  const submit = () => {
    setError('')
    const value = Number(threshold)
    if (!name.trim()) return setError(t`Give the rule a name.`)
    if (!(value > 0)) return setError(t`The threshold must be more than 0.`)
    save.mutate({
      agent: runMetric && agent ? agent : null,
      enabled,
      environment,
      metric,
      name: name.trim(),
      notifyEmails: emails
        .split(/[\s,;]+/)
        .map((e) => e.trim())
        .filter(Boolean),
      severity,
      teamsWebhook: teams.trim()
        ? teams.trim()
        : removeTeams
          ? ''
          : rule
            ? undefined
            : '',
      threshold: value,
      windowMinutes,
    })
  }

  return (
    <Modal width={560} opened onClose={() => !save.isPending && onClose()}>
      <form
        className='flex flex-col gap-4 p-5'
        // The app's own messages (submit) replace the browser's "Please fill out this field" bubble.
        noValidate
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        <div className='flex items-start justify-between gap-3'>
          <div>
            <h3 className='text-15 font-semibold text-gray-13'>
              {rule ? t`Edit alert rule` : t`New alert rule`}
            </h3>
            <p className='text-13 text-gray-10'>
              {environment === 'sandbox'
                ? t`For the Sandbox. Checked every 5 minutes.`
                : t`For the App. Checked every 5 minutes.`}
            </p>
          </div>
          <Button
            aria-label={t`Close`}
            color='gray'
            icon='lucide:x'
            size='sm'
            variant='ghost'
            onClick={onClose}
          />
        </div>

        <InputText
          label={t`Name`}
          placeholder={t`e.g. AP Agent failing`}
          value={name}
          autoFocus
          required
          onChange={setName}
        />
        <div className='grid grid-cols-2 gap-3'>
          <InputSelect
            label={t`Watch`}
            options={metricOptions}
            value={
              metricOptions.find((o) => o.value === metric) ?? metricOptions[0]
            }
            onChange={(o) =>
              setMetric((o?.value as AlertMetric) || 'failed_runs')
            }
          />
          <InputSelect
            disabled={!runMetric}
            label={t`Agent`}
            options={agentOptions}
            value={
              (runMetric && agentOptions.find((o) => o.value === agent)) ||
              agentOptions[0]
            }
            onChange={(o) => setAgent(String(o?.value ?? ''))}
          />
          <InputNumber
            decimalScale={2}
            label={t`Alert when it reaches`}
            min={0}
            value={threshold}
            allowDecimal
            required
            onChange={setThreshold}
          />
          <InputSelect
            label={t`Within`}
            options={windowOptions}
            value={
              windowOptions.find((o) => o.value === String(windowMinutes)) ??
              windowOptions[1]
            }
            onChange={(o) => setWindowMinutes(Number(o?.value ?? 60))}
          />
          <InputSelect
            label={t`Severity`}
            options={severityOptions}
            value={
              severityOptions.find((o) => o.value === severity) ??
              severityOptions[0]
            }
            onChange={(o) =>
              setSeverity((o?.value as AlertSeverity) || 'warning')
            }
          />
          <div className='flex items-end pb-1.5'>
            <InputSwitch
              checked={enabled}
              label={t`Rule is on`}
              onChange={setEnabled}
            />
          </div>
        </div>
        <InputTextarea
          description={t`One per line or separated by commas. Up to 10.`}
          label={t`Email`}
          placeholder='ops@company.com'
          rows={2}
          value={emails}
          onChange={setEmails}
        />
        <div className='flex flex-col gap-1'>
          <InputText
            label={t`Microsoft Teams channel`}
            value={teams}
            description={
              rule?.hasTeamsWebhook && !removeTeams
                ? t`A channel is saved. Paste a new link to replace it, or leave this empty to keep it.`
                : t`The channel's incoming webhook or Workflows link (https://….webhook.office.com/… or ….logic.azure.com/…).`
            }
            placeholder={
              rule?.hasTeamsWebhook && !removeTeams
                ? t`Saved channel`
                : 'https://'
            }
            onChange={setTeams}
          />
          {rule?.hasTeamsWebhook ? (
            <button
              className='self-start text-12 text-primary-11 hover:underline'
              type='button'
              onClick={() => {
                setRemoveTeams(!removeTeams)
                setTeams('')
              }}
            >
              {removeTeams
                ? t`Keep the saved channel`
                : t`Remove the saved channel`}
            </button>
          ) : null}
        </div>

        {error ? (
          <p className='text-13 text-red-11' role='alert'>
            {error}
          </p>
        ) : null}
        <div className='flex justify-end gap-2'>
          <Button
            color='gray'
            disabled={save.isPending}
            label={t`Cancel`}
            variant='outline'
            onClick={onClose}
          />
          <Button
            label={rule ? t`Save` : t`Add rule`}
            loading={save.isPending}
            type='submit'
          />
        </div>
      </form>
    </Modal>
  )
}

function AlertsTable({
  acknowledging,
  alerts,
  onAcknowledge,
}: {
  acknowledging: null | string | undefined
  alerts: AlertRow[]
  onAcknowledge: (id: string) => void
}) {
  const { t } = useLingui()
  const labels = useLabels()
  return (
    <div className='max-h-[360px] overflow-auto rounded-[10px] border border-gray-3'>
      <Table>
        <thead>
          <tr>
            {[t`Fired`, t`Rule`, t`What happened`, t`Status`, ''].map(
              (h, i) => (
                <Th key={i}>{h}</Th>
              ),
            )}
          </tr>
        </thead>
        <tbody>
          {alerts.map((a) => {
            const value = formatAlertValue(a.metric, a.value)
            const threshold = formatAlertValue(a.metric, a.threshold)
            const windowText = labels.window[a.windowMinutes] ?? ''
            const metric = labels.metric[a.metric] ?? a.metric
            return (
              <tr className={ROW} key={a.id}>
                <td className='text-12 whitespace-nowrap text-gray-10'>
                  {formatDatetime(a.firedAt, 'datetime')}
                </td>
                <td>
                  <div className='flex items-center gap-1.5 font-semibold text-gray-13'>
                    <SeverityDot severity={a.severity} />
                    <span className='truncate'>{a.ruleName}</span>
                  </div>
                  {a.agent ? (
                    <div className='text-12 text-gray-10'>{a.agent}</div>
                  ) : null}
                </td>
                <td className='max-w-[380px]'>
                  <div>{t`${metric}: ${value} in ${windowText} (alert at ${threshold})`}</div>
                  <Notified alert={a} />
                </td>
                <td>
                  <StateChip alert={a} />
                </td>
                <td className='text-right'>
                  {a.state === 'open' ? (
                    <Button
                      color='gray'
                      label={t`Acknowledge`}
                      loading={acknowledging === a.id}
                      size='sm'
                      variant='outline'
                      onClick={() => onAcknowledge(a.id)}
                    />
                  ) : null}
                </td>
              </tr>
            )
          })}
        </tbody>
      </Table>
    </div>
  )
}

/** The server's message ({ error }) or a general one. */
function errorText(e: unknown, fallback: string): string {
  if (isAxiosError(e)) {
    const data = e.response?.data as { error?: string } | undefined
    if (data?.error) return data.error
  }
  return fallback
}

function Notified({ alert }: { alert: AlertRow }) {
  const { t } = useLingui()
  if (alert.notified.length === 0) return null
  const failed = alert.notified.filter((n) => !n.ok).length
  const count = alert.notified.length
  return (
    <div className={cn('text-12', failed ? 'text-orange-11' : 'text-gray-9')}>
      {failed
        ? t`Told ${count} recipients, ${failed} could not be reached`
        : t`Told ${count} recipients`}
    </div>
  )
}

function RulesTable({
  rules,
  testing,
  onDelete,
  onEdit,
  onTest,
}: {
  rules: AlertRule[]
  testing: null | string | undefined
  onDelete: (rule: AlertRule) => void
  onEdit: (rule: AlertRule) => void
  onTest: (id: string) => void
}) {
  const { t } = useLingui()
  const labels = useLabels()
  return (
    <div className='overflow-auto rounded-[10px] border border-gray-3'>
      <Table>
        <thead>
          <tr>
            {[t`Rule`, t`Alerts when`, t`Tell`, t`On`, ''].map((h, i) => (
              <Th key={i}>{h}</Th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rules.map((r) => {
            const metric = labels.metric[r.metric] ?? r.metric
            const threshold = formatAlertValue(r.metric, r.threshold)
            const windowText = labels.window[r.windowMinutes] ?? ''
            const emails = r.notifyEmails.length
            return (
              <tr className={ROW} key={r.id}>
                <td>
                  <div className='flex items-center gap-1.5 font-semibold text-gray-13'>
                    <SeverityDot severity={r.severity} />
                    <span className='truncate'>{r.name}</span>
                  </div>
                  <div className='text-12 text-gray-10'>
                    {r.agent ?? t`All agents`}
                  </div>
                </td>
                <td>{t`${metric} reaches ${threshold} in ${windowText}`}</td>
                <td className='text-12 text-gray-11'>
                  <div className='flex flex-wrap items-center gap-2'>
                    {emails ? (
                      <span
                        className='inline-flex items-center gap-1'
                        title={r.notifyEmails.join(', ')}
                      >
                        <Icon icon='lucide:mail' width={13} />
                        {emails}
                      </span>
                    ) : null}
                    {r.hasTeamsWebhook ? (
                      <span className='inline-flex items-center gap-1'>
                        <Icon icon='lucide:message-square' width={13} />
                        {t`Teams`}
                      </span>
                    ) : null}
                    {!emails && !r.hasTeamsWebhook ? (
                      <span className='text-gray-9'>{t`Only this page`}</span>
                    ) : null}
                  </div>
                </td>
                <td>
                  <span
                    className={cn(
                      'text-12 font-medium',
                      r.enabled ? 'text-green-11' : 'text-gray-9',
                    )}
                  >
                    {r.enabled ? t`On` : t`Off`}
                  </span>
                </td>
                <td className='text-right whitespace-nowrap'>
                  <div className='inline-flex gap-1'>
                    <Button
                      color='gray'
                      disabled={!emails && !r.hasTeamsWebhook}
                      label={t`Send test`}
                      loading={testing === r.id}
                      size='sm'
                      variant='ghost'
                      onClick={() => onTest(r.id)}
                    />
                    <Button
                      color='gray'
                      label={t`Edit`}
                      size='sm'
                      variant='ghost'
                      onClick={() => onEdit(r)}
                    />
                    <Button
                      aria-label={t`Delete`}
                      color='gray'
                      icon='lucide:trash-2'
                      size='sm'
                      variant='ghost'
                      onClick={() => onDelete(r)}
                    />
                  </div>
                </td>
              </tr>
            )
          })}
        </tbody>
      </Table>
    </div>
  )
}

function SeverityDot({ severity }: { severity: AlertSeverity }) {
  const { t } = useLingui()
  return (
    <span
      aria-label={severity === 'critical' ? t`Critical` : t`Warning`}
      role='img'
      className={cn(
        'inline-block size-2 shrink-0 rounded-full',
        severity === 'critical' ? 'bg-red-9' : 'bg-orange-9',
      )}
    />
  )
}

function StateChip({ alert }: { alert: AlertRow }) {
  const { t } = useLingui()
  const by = alert.acknowledgedBy ?? ''
  const label =
    alert.state === 'open'
      ? t`Open`
      : alert.state === 'acknowledged'
        ? t`Acknowledged`
        : t`Resolved`
  return (
    <span
      title={alert.state === 'acknowledged' && by ? t`By ${by}` : undefined}
      className={cn(
        'inline-flex items-center rounded-full border px-2 py-0.5 text-11 font-medium whitespace-nowrap',
        alert.state === 'open' &&
          (alert.severity === 'critical'
            ? 'border-red-6 bg-red-3 text-red-11'
            : 'border-orange-6 bg-orange-3 text-orange-11'),
        alert.state === 'acknowledged' &&
          'border-blue-6 bg-blue-3 text-blue-11',
        alert.state === 'resolved' && 'border-gray-5 bg-gray-2 text-gray-10',
      )}
    >
      {label}
    </span>
  )
}

function useLabels() {
  const { t } = useLingui()
  const metric: Record<AlertMetric, string> = {
    credits: t`Credits used`,
    failed_runs: t`Failed runs`,
    failed_sign_ins: t`Failed sign-ins`,
    failure_rate: t`Failure rate (%)`,
    review_rate: t`Runs sent for review (%)`,
    slow_runs: t`Slowest 5% of runs (seconds)`,
    system_failures: t`Failed calls to connected systems`,
  }
  const window: Record<number, string> = {
    15: t`15 minutes`,
    60: t`1 hour`,
    360: t`6 hours`,
    1440: t`24 hours`,
  }
  return { metric, window }
}

const ROW =
  '[&>td]:border-b [&>td]:border-gray-3 [&>td]:px-3 [&>td]:py-2 [&>td]:text-13 hover:[&>td]:bg-gray-2'

function Th({ children }: { children: string }) {
  return (
    <th className='sticky top-0 z-[1] border-b border-gray-3 bg-gray-2 px-3 py-2 text-left text-12 font-semibold whitespace-nowrap text-gray-10'>
      {children}
    </th>
  )
}
