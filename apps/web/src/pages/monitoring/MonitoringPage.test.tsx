// @vitest-environment jsdom
//
// Dashboard › Monitoring: tiles, time range, agents, failures (opens the Audit & Logs popup), link to Audit & Logs.
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AuditStatus } from '@/api/v6/auditLogs'
import type {
  AlertRule,
  MonitoringAlertsView,
  MonitoringSnapshot,
} from '@/api/v6/monitoring'
import { renderWithProviders } from '@/test-utils/renderWithProviders'
import { AlertsSection } from './MonitoringAlerts'
import {
  agentHealth,
  causeLabel,
  change,
  formatAlertValue,
  percent,
  systemHealth,
} from './monitoringFormat'
import { Monitoring } from './MonitoringPage'

const RUN_ID = '00000000-0000-4000-8000-0000000000aa'

const snapshot: MonitoringSnapshot = {
  agent: null,
  agents: [
    {
      agent: 'AP Agent',
      avgMs: 1500,
      credits: 14,
      failed: 2,
      finished: 12,
      kind: 'builtin',
      p95Ms: 1900,
      review: 0,
      runs: 14,
      slowestMs: 2000,
    },
    {
      agent: 'Lead Qualifier',
      avgMs: 60000,
      credits: 1.5,
      failed: 0,
      finished: 2,
      kind: 'builder',
      p95Ms: 60000,
      review: 1,
      runs: 3,
      slowestMs: 60000,
      version: 'v3',
    },
  ],
  agentSeries: [
    { agent: 'AP Agent', runs: [14] },
    { agent: 'Lead Qualifier', runs: [3] },
  ],
  categories: [{ category: 'connector', events: 3 }],
  environment: 'app',
  failureCauses: [{ cause: 'SAP_TIMEOUT', runs: 2 }],
  from: '2026-12-14T11:00:00Z',
  latestFailures: [
    {
      action: 'agent.run_failed',
      actorEmail: null,
      actorName: 'AP Agent',
      actorType: 'agent',
      agent: 'AP Agent',
      agentKind: 'builtin',
      category: 'agent',
      createdAt: '2026-12-15T10:40:00Z',
      id: '00000000-0000-4000-8000-000000000001',
      result: 'failed',
      runId: RUN_ID,
      severity: 'warning',
      targetId: 'INV-1',
      targetName: 'INV-1',
      targetType: 'invoice',
      title: 'AP Agent failed on INV-1: SAP timeout',
    },
  ],
  openAlerts: null,
  previous: {
    avgMs: null,
    credits: 10,
    events: 30,
    failed: 1,
    finished: 9,
    p95Ms: null,
    review: 0,
    runs: 10,
    slowestMs: null,
  },
  range: '24h',
  series: [
    {
      at: '2026-12-15T10:00:00Z',
      avgMs: 1588,
      credits: 15.5,
      events: 42,
      failed: 2,
      finished: 14,
      p95Ms: 31000,
      review: 1,
      runs: 17,
    },
  ],
  signIns: [{ at: '2026-12-15T10:00:00Z', failed: 1, succeeded: 4 }],
  step: '1h',
  steps: [
    { avgMs: 7000, name: 'Read invoice', runs: 14 },
    { avgMs: 4600, name: 'Look up PO in SAP', runs: 14 },
  ],
  stepsAgent: 'AP Agent',
  systems: [
    {
      agents: ['AP Agent'],
      avgMs: 15200,
      calls: 2,
      failed: 1,
      lastFailedAt: '2026-12-15T10:36:00Z',
      p95Ms: 30000,
      system: 'SAP',
    },
  ],
  tiles: {
    avgMs: 1588,
    credits: 15.5,
    events: 42,
    failed: 2,
    finished: 14,
    p95Ms: 31000,
    review: 1,
    runs: 17,
    slowestMs: 60000,
  },
  to: '2026-12-15T11:00:00Z',
}

const api = vi.hoisted(() => ({
  acknowledgeAlert: vi.fn(async () => undefined),
  deleteAlertRule: vi.fn(async () => undefined),
  saveAlertRule: vi.fn(async () => ({})),
  testAlertRule: vi.fn(async () => []),
  getMonitoring: vi.fn(),
  getMonitoringAlerts: vi.fn(),
}))
vi.mock('@/api/v6/monitoring', () => ({ ...api }))

vi.mock('@/api/v6/billing', () => ({
  getCreditsMaster: vi.fn(async () => ({
    data: { initialCredit: 5000, overallConsumedCredit: 120 },
    error: '',
  })),
}))

const audit = vi.hoisted(() => ({
  getAuditEvent: vi.fn(async () => ({
    changes: null,
    context: null,
    correlationId: null,
    durationMs: null,
    event: {},
    httpMethod: null,
    ipAddress: null,
    path: null,
    source: 'agent',
    statusCode: null,
  })),
  getAuditRun: vi.fn(async () => ({
    agent: 'AP Agent',
    agentKind: 'builtin',
    agentVersion: null,
    credits: 1,
    durationMs: 30000,
    errorCode: 'SAP_TIMEOUT',
    finishedAt: '2026-12-15T10:40:00Z',
    inputTokens: null,
    model: null,
    outcome: 'failed',
    outcomeReason: 'SAP did not answer in 30 s',
    outputTokens: null,
    runId: RUN_ID,
    startedAt: '2026-12-15T10:39:30Z',
    startedBy: null,
    stepList: [],
    steps: 0,
    subjectId: 'INV-1',
    subjectName: 'INV-1',
    subjectType: 'invoice',
    triggerType: 'mailbox',
  })),
  getAuditStatus: vi.fn(),
}))
vi.mock('@/api/v6/auditLogs', () => ({ ...audit }))

const navigate = vi.hoisted(() => vi.fn())
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useNavigate: () => navigate,
}))
vi.mock('@iconify/react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@iconify/react')>()),
  Icon: () => <span />,
}))

const status: AuditStatus = {
  agents: [
    { kind: 'builder', name: 'Lead Qualifier' },
    { kind: 'builtin', name: 'AP Agent' },
  ],
  enabled: true,
  environment: 'app',
  retention: [],
}

beforeEach(() => {
  api.getMonitoringAlerts.mockResolvedValue({
    alerts: [],
    environment: 'app',
    ready: true,
    rules: [],
  })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('Monitoring', () => {
  it('shows the overview tiles with the change against the previous period', async () => {
    api.getMonitoring.mockResolvedValue(snapshot)
    renderWithProviders(<Monitoring status={status} />)

    expect(await screen.findByText('17')).toBeTruthy() // agent runs
    expect(screen.getByText('▲ 70%')).toBeTruthy() // 17 runs against 10 before
    expect(screen.getAllByText('vs previous 24 hours').length).toBeGreaterThan(
      0,
    )
    expect(screen.getByText('82%')).toBeTruthy() // 14 of 17 finished without help
    expect(screen.getByText('▼ 8 pts')).toBeTruthy() // 82% against 90% before
    expect(screen.getByText('▲ 1')).toBeTruthy() // 2 failed against 1 before
    expect(screen.getByText(/mostly SAP timeout/)).toBeTruthy()
    expect(screen.getByText('31.0 s')).toBeTruthy() // slowest 5%, over the 30 s target
    expect(screen.getByText('above the 30 s target')).toBeTruthy()
    expect(
      await screen.findByText('all AI this month: 120 of 5,000'),
    ).toBeTruthy()
    expect(api.getMonitoring).toHaveBeenCalledWith(
      { agent: undefined, environment: 'app', range: '24h' },
      expect.anything(),
    )

    // The filter bar of Audit & Logs, with the agent filter.
    expect(screen.getByRole('button', { name: /^Agent/ })).toBeTruthy()
  })

  it('shows the runs in progress and the time and environment chips', async () => {
    api.getMonitoring.mockResolvedValue({ ...snapshot, running: 3 })
    renderWithProviders(<Monitoring status={status} />)

    expect(await screen.findByText('3 running now')).toBeTruthy()
    expect(screen.getByText(/every 30 s/)).toBeTruthy()
    expect(screen.getAllByText(/Last 24 hours/).length).toBeGreaterThan(0) // Time chip
    expect(screen.getAllByText(/App/).length).toBeGreaterThan(0) // Environment chip
  })

  it('shows every section on one page, as in the design', async () => {
    api.getMonitoring.mockResolvedValue(snapshot)
    renderWithProviders(<Monitoring status={status} />)
    await screen.findByText('17')

    for (const heading of [
      'Overview',
      'AI agents',
      'Failures',
      'Performance',
      'Connected systems',
      'Sign-ins & activity',
      'Alerts',
    ])
      expect(
        screen.getByRole('heading', {
          level: 2,
          name: new RegExp(`^${heading}`),
        }),
      ).toBeTruthy()
    expect(screen.getByText('Runs per hour by agent')).toBeTruthy()
    expect(screen.getByText('Result of runs, last 24 hours')).toBeTruthy()
    expect(screen.getByText('All agents: slowest 5% of runs')).toBeTruthy()
    expect(screen.getByText('Where the time goes: AP Agent')).toBeTruthy()
    expect(screen.getByText('Read invoice')).toBeTruthy()
    expect(screen.getByText('7.0 s')).toBeTruthy()
    expect(screen.getByText('Agent Builder · v3')).toBeTruthy()
    expect(screen.getByText('Sent for review')).toBeTruthy()
  })

  it('shows runs by agent as a table', async () => {
    api.getMonitoring.mockResolvedValue(snapshot)
    renderWithProviders(<Monitoring status={status} />)
    await screen.findByText('17')

    fireEvent.click(screen.getByRole('button', { name: 'Table' }))
    expect(
      screen.getByRole('columnheader', { name: 'Lead Qualifier' }),
    ).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Chart' })).toBeTruthy()
  })

  it('lists failures and opens the failed run in the Audit & Logs popup', async () => {
    api.getMonitoring.mockResolvedValue(snapshot)
    renderWithProviders(<Monitoring status={status} />)
    await screen.findByText('17')

    expect(screen.getByText('SAP timeout')).toBeTruthy() // cause, from SAP_TIMEOUT
    expect(
      screen.getByText('2 failed runs, last 24 hours, grouped by cause'),
    ).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'INV-1' }))
    await waitFor(() =>
      expect(audit.getAuditRun).toHaveBeenCalledWith(RUN_ID, 'app'),
    )
    expect(await screen.findByText('SAP did not answer in 30 s')).toBeTruthy()
  })

  it('opens Audit & Logs for an agent and shows connected systems', async () => {
    api.getMonitoring.mockResolvedValue(snapshot)
    renderWithProviders(<Monitoring status={status} />)
    await screen.findByText('17')

    fireEvent.click(screen.getByRole('button', { name: 'Lead Qualifier' }))
    expect(navigate).toHaveBeenCalledWith({
      search: { agent: 'Lead Qualifier', page: 'audit-monitoring' },
      to: '/settings',
    })

    const sap = within(screen.getByText('SAP').closest('tr')!)
    expect(sap.getByText('AP Agent')).toBeTruthy() // used by
    expect(sap.getByText('1 (50%)')).toBeTruthy()
    expect(sap.getByText('Failing')).toBeTruthy() // 1 of 2 calls failed

    fireEvent.click(screen.getByText('Open Audit & Logs'))
    expect(navigate).toHaveBeenLastCalledWith({
      search: { agent: undefined, page: 'audit-monitoring' },
      to: '/settings',
    })
  })

  it('says so when Monitoring cannot be loaded', async () => {
    api.getMonitoring.mockRejectedValue(new Error('503'))
    renderWithProviders(<Monitoring status={status} />)
    expect(
      await screen.findByText(
        'Live Monitoring could not be loaded. Try again.',
      ),
    ).toBeTruthy()
  })
})

describe('monitoringFormat', () => {
  it('rates agents and systems', () => {
    expect(agentHealth({ failed: 0, p95Ms: 1000, runs: 0 })).toBe('idle')
    expect(agentHealth({ failed: 0, p95Ms: 1000, runs: 100 })).toBe('healthy')
    expect(agentHealth({ failed: 3, p95Ms: 1000, runs: 100 })).toBe('watch')
    expect(agentHealth({ failed: 0, p95Ms: 31000, runs: 100 })).toBe('watch')
    expect(agentHealth({ failed: 10, p95Ms: 1000, runs: 100 })).toBe('failing')
    expect(systemHealth({ calls: 100, failed: 1 })).toBe('healthy')
    expect(systemHealth({ calls: 100, failed: 2 })).toBe('watch')
    expect(systemHealth({ calls: 100, failed: 10 })).toBe('failing')
  })

  it('formats shares and changes', () => {
    expect(percent(14, 17)).toBe('82%')
    expect(percent(1, 300)).toBe('0.3%')
    expect(percent(1, 0)).toBe('-')
    expect(change(17, 10)).toBe(70)
    expect(change(5, 0)).toBeNull()
  })

  it('reads error codes as words', () => {
    expect(causeLabel('SAP_TIMEOUT')).toBe('SAP timeout')
    expect(causeLabel('PO_NOT_FOUND')).toBe('PO not found')
    expect(causeLabel('TIMEOUT')).toBe('Timeout')
    expect(causeLabel('Vendor not found')).toBe('Vendor not found')
  })
})

const rule: AlertRule = {
  agent: 'AP Agent',
  createdAt: '2026-12-15T09:00:00Z',
  createdBy: 'admin@acme.com',
  enabled: true,
  environment: 'app',
  hasTeamsWebhook: true,
  id: 'r1',
  metric: 'failed_runs',
  name: 'AP failing',
  notifyEmails: ['ops@acme.com'],
  severity: 'critical',
  threshold: 5,
  updatedAt: '2026-12-15T09:00:00Z',
  windowMinutes: 60,
}

const alertsView: MonitoringAlertsView = {
  alerts: [
    {
      acknowledgedAt: null,
      acknowledgedBy: null,
      agent: 'AP Agent',
      environment: 'app',
      firedAt: '2026-12-15T10:40:00Z',
      id: 'a1',
      metric: 'failed_runs',
      notified: [
        { channel: 'email', ok: true, to: 'ops@acme.com' },
        { channel: 'teams', ok: false, to: 'Teams channel' },
      ],
      resolvedAt: null,
      ruleId: 'r1',
      ruleName: 'AP failing',
      severity: 'critical',
      state: 'open',
      threshold: 5,
      value: 7,
      windowMinutes: 60,
    },
  ],
  environment: 'app',
  ready: true,
  rules: [rule],
}

describe('Monitoring alerts', () => {
  it('shows open alerts on the overview and acknowledges one', async () => {
    api.getMonitoring.mockResolvedValue({ ...snapshot, openAlerts: 1 })
    api.getMonitoringAlerts.mockResolvedValue(alertsView)
    renderWithProviders(<Monitoring status={status} />)

    fireEvent.click(
      await screen.findByRole('button', { name: 'Open alerts: go to Alerts' }),
    )
    expect(await screen.findByText('1 critical')).toBeTruthy()
    expect(
      await screen.findByText('Failed runs: 7 in 1 hour (alert at 5)'),
    ).toBeTruthy()
    expect(
      screen.getByText('Told 2 recipients, 1 could not be reached'),
    ).toBeTruthy()
    expect(screen.getByText('Failed runs reaches 5 in 1 hour')).toBeTruthy()
    expect(api.getMonitoringAlerts).toHaveBeenCalledWith(
      'app',
      expect.anything(),
    )

    fireEvent.click(screen.getByText('Acknowledge'))
    await waitFor(() =>
      expect(api.acknowledgeAlert).toHaveBeenCalledWith('a1', 'app'),
    )
  })

  it('adds a rule and sends its fields', async () => {
    api.getMonitoringAlerts.mockResolvedValue({
      ...alertsView,
      alerts: [],
      rules: [],
    })
    renderWithProviders(
      <AlertsSection agents={['AP Agent']} environment='sandbox' />,
    )

    fireEvent.click(await screen.findByText('New rule'))
    fireEvent.click(await screen.findByText('Add rule'))
    expect(await screen.findByText('Give the rule a name.')).toBeTruthy()
    expect(api.saveAlertRule).not.toHaveBeenCalled()

    fireEvent.change(screen.getByLabelText(/^Name/), {
      target: { value: 'Too many failures' },
    })
    fireEvent.change(screen.getByLabelText(/^Email/), {
      target: { value: 'ops@acme.com, it@acme.com' },
    })
    fireEvent.click(screen.getByText('Add rule'))
    await waitFor(() =>
      expect(api.saveAlertRule).toHaveBeenCalledWith(null, {
        agent: null,
        enabled: true,
        environment: 'sandbox',
        metric: 'failed_runs',
        name: 'Too many failures',
        notifyEmails: ['ops@acme.com', 'it@acme.com'],
        severity: 'warning',
        teamsWebhook: '',
        threshold: 5,
        windowMinutes: 60,
      }),
    )
  })

  it('keeps the saved Teams link unless it is replaced or removed', async () => {
    api.getMonitoringAlerts.mockResolvedValue(alertsView)
    renderWithProviders(
      <AlertsSection agents={['AP Agent']} environment='app' />,
    )

    fireEvent.click(await screen.findByText('Edit'))
    fireEvent.click(await screen.findByText('Save'))
    await waitFor(() =>
      expect(api.saveAlertRule).toHaveBeenLastCalledWith(
        'r1',
        expect.objectContaining({ agent: 'AP Agent', teamsWebhook: undefined }),
      ),
    )
  })

  it('says when the alert tables are not there yet', async () => {
    api.getMonitoringAlerts.mockResolvedValue({ ...alertsView, ready: false })
    renderWithProviders(<AlertsSection agents={[]} environment='app' />)
    expect(await screen.findByText('Alerts are not set up yet')).toBeTruthy()
  })

  it('formats alert values with their unit', () => {
    expect(formatAlertValue('failure_rate', 12.5)).toBe('12.5%')
    expect(formatAlertValue('slow_runs', 42)).toBe('42 s')
    expect(formatAlertValue('failed_runs', 7)).toBe('7')
  })
})
