// @vitest-environment jsdom
//
// Settings › Audit & Logs (log database): list, quick views, popup with ‹ › and the agent run's steps, archive request.
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AuditEventRow, AuditRun, AuditStatus } from '@/api/v6/auditLogs'
import { renderWithProviders } from '@/test-utils/renderWithProviders'
import {
  customerSteps,
  eventTone,
  formatDuration,
  tokenText,
} from './auditLabels'
import AuditLogs from './AuditLogs'

const RUN_ID = '00000000-0000-4000-8000-0000000000aa'

const rows: AuditEventRow[] = [
  {
    action: 'agent.run_review',
    actorEmail: null,
    actorName: 'AP Agent',
    actorType: 'agent',
    agent: 'AP Agent',
    agentKind: 'builtin',
    category: 'agent',
    createdAt: '2026-12-14T10:42:00Z',
    id: '00000000-0000-4000-8000-000000000001',
    result: 'review',
    runId: RUN_ID,
    severity: 'info',
    targetId: 'INV-778',
    targetName: 'INV-778 from ABC Supplies',
    targetType: 'invoice',
    title: 'AP Agent sent INV-778 from ABC Supplies for review',
  },
  {
    action: 'user.role_changed',
    actorEmail: 'priya@acme.test',
    actorName: 'Priya Raman',
    actorType: 'user',
    agent: null,
    agentKind: null,
    category: 'access',
    createdAt: '2026-12-14T10:30:00Z',
    id: '00000000-0000-4000-8000-000000000002',
    result: 'success',
    runId: null,
    severity: 'info',
    targetId: 'u-1',
    targetName: 'Arun Kumar',
    targetType: 'user',
    title: 'Changed role of Arun Kumar',
  },
]

const run: AuditRun = {
  agent: 'AP Agent',
  agentKind: 'builtin',
  agentVersion: null,
  credits: 1,
  durationMs: 18400,
  errorCode: null,
  finishedAt: '2026-12-14T10:42:00Z',
  inputTokens: 4850,
  model: 'gpt-4.1',
  outcome: 'review',
  outcomeReason: 'Price 3.3% above PO',
  outputTokens: 910,
  runId: RUN_ID,
  startedAt: '2026-12-14T10:41:42Z',
  startedBy: null,
  stepList: [
    {
      durationMs: 7000,
      errorMessage: null,
      evidence: null,
      inputTokens: null,
      model: null,
      name: 'Read invoice',
      outputTokens: null,
      seq: 1,
      startedAt: '2026-12-14T10:41:42Z',
      status: 'done',
      summary: 'Read the invoice (4 key fields found)',
    },
    {
      durationMs: 400,
      errorMessage: null,
      evidence: { price_tolerance_pct: 2 },
      inputTokens: null,
      model: null,
      name: 'Match to PO',
      outputTokens: null,
      seq: 2,
      startedAt: '2026-12-14T10:41:50Z',
      status: 'review',
      summary: 'Partially matched: Price 3.3% above PO',
    },
  ],
  steps: 2,
  subjectId: 'INV-778',
  subjectName: 'INV-778 from ABC Supplies',
  subjectType: 'invoice',
  triggerType: 'workflow',
}

const api = vi.hoisted(() => ({
  exportAuditLogs: vi.fn(async () => {}),
  requestArchivedLogs: vi.fn(async () => {}),
  getAuditEvent: vi.fn(async (id: string) => ({
    changes: id.endsWith('2')
      ? [{ field: 'Role', new: 'Admin', old: 'Viewer' }]
      : null,
    context: null,
    correlationId: 'corr-1',
    durationMs: null,
    event: {},
    httpMethod: null,
    ipAddress: '10.0.0.1',
    path: null,
    source: 'api',
    statusCode: null,
  })),
  getAuditEvents: vi.fn(async () => ({
    beforeLivePeriod: false,
    from: '2026-12-07T00:00:00Z',
    items: [] as AuditEventRow[],
    nextCursor: null,
    to: '2026-12-14T00:00:00Z',
  })),
  getAuditRun: vi.fn(async () => run),
}))
vi.mock('@/api/v6/auditLogs', () => ({ ...api }))
vi.mock('@iconify/react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@iconify/react')>()),
  Icon: () => <span />,
}))

const status: AuditStatus = {
  agents: [{ kind: 'builtin', name: 'AP Agent' }],
  enabled: true,
  environment: 'app',
  retention: [
    {
      archive: true,
      archiveYears: 7,
      environment: 'app',
      liveMonths: 12,
      table: 'events',
    },
  ],
}

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('AuditLogs', () => {
  it('lists events and opens the popup with the run steps, then moves with ›', async () => {
    api.getAuditEvents.mockResolvedValue({
      beforeLivePeriod: false,
      from: '',
      items: rows,
      nextCursor: null,
      to: '',
    })
    renderWithProviders(<AuditLogs status={status} />)

    const first = await screen.findByText(rows[0].title)
    expect(screen.getByText('Changed role of Arun Kumar')).toBeTruthy()
    expect(api.getAuditEvents).toHaveBeenCalledWith(
      expect.objectContaining({ environment: 'app', view: 'all' }),
      null,
      expect.anything(),
    )

    fireEvent.click(first)
    expect(await screen.findByText('Why it was sent for review')).toBeTruthy()
    expect(await screen.findByText('Match to PO')).toBeTruthy()
    expect(
      screen.getByText('Partially matched: Price 3.3% above PO'),
    ).toBeTruthy()
    expect(api.getAuditRun).toHaveBeenCalledWith(RUN_ID, 'app')
    expect(screen.getByText('5,760 (4,850 in · 910 out)')).toBeTruthy()

    // Evidence opens on click.
    fireEvent.click(screen.getByText('Match to PO'))
    expect(await screen.findByText('price tolerance pct')).toBeTruthy()

    // › moves to the next entry: what changed.
    fireEvent.click(screen.getByLabelText('Next'))
    expect(await screen.findByText('Viewer')).toBeTruthy()
    expect(screen.getByText('Admin')).toBeTruthy()
  })

  it('says what was deleted, by whom and when, without before / after', async () => {
    const deleted: AuditEventRow = {
      ...rows[1],
      action: 'repository.deleted',
      category: 'data',
      id: '00000000-0000-4000-8000-000000000003',
      targetName: 'Testing template folder',
      targetType: 'repository',
      title: 'Repository deleted: Testing template folder',
    }
    api.getAuditEvent.mockResolvedValueOnce({
      changes: [{ field: 'Name', new: '', old: 'Testing template folder' }],
      context: null,
      correlationId: 'corr-2',
      durationMs: null,
      event: {},
      httpMethod: null,
      ipAddress: '10.0.0.1',
      path: null,
      source: 'trigger',
      statusCode: null,
    })
    api.getAuditEvents.mockResolvedValue({
      beforeLivePeriod: false,
      from: '',
      items: [deleted],
      nextCursor: null,
      to: '',
    })
    renderWithProviders(<AuditLogs status={status} />)
    fireEvent.click(await screen.findByText(deleted.title))
    expect(await screen.findByText('Event')).toBeTruthy()
    await waitFor(() => expect(api.getAuditEvent).toHaveBeenCalled())
    expect(screen.queryByText('What changed')).toBeNull()
    expect(
      screen.queryByText('No more details were recorded for this entry.'),
    ).toBeNull()
    expect(
      screen.getByText(
        /^Folder “Testing template folder” was deleted by Priya Raman on .+\.$/,
      ),
    ).toBeTruthy()
  })

  it('switches quick views and shows the empty state', async () => {
    api.getAuditEvents.mockResolvedValue({
      beforeLivePeriod: false,
      from: '',
      items: [],
      nextCursor: null,
      to: '',
    })
    renderWithProviders(<AuditLogs status={status} />)
    expect(await screen.findByText('No logs found')).toBeTruthy()
    fireEvent.click(screen.getByText('Needs attention'))
    await waitFor(() =>
      expect(api.getAuditEvents).toHaveBeenLastCalledWith(
        expect.objectContaining({ view: 'attention' }),
        null,
        expect.anything(),
      ),
    )
  })
})

describe('auditLabels', () => {
  it('maps result and severity to one tone', () => {
    expect(eventTone({ result: 'review', severity: 'info' })).toBe('review')
    expect(eventTone({ result: 'failed', severity: 'info' })).toBe('bad')
    expect(eventTone({ result: 'success', severity: 'warning' })).toBe('warn')
    expect(eventTone({ result: 'success', severity: 'info' })).toBe('good')
  })

  it('shows steps in plain words, without AI calls, retries as one step', () => {
    const step = (name: string, status = 'done', durationMs = 1000) => ({
      durationMs,
      errorMessage: null,
      evidence: null,
      inputTokens: null,
      model: null,
      name,
      outputTokens: null,
      seq: 0,
      startedAt: '2026-12-16T00:00:00Z',
      status,
      summary: null,
    })
    const steps = customerSteps([
      step('AI call'),
      step('Tool: list_attachments', 'failed', 30000),
      step('AI call'),
      step('Tool: list_attachments', 'failed', 30000),
      step('AI call'),
      step('Tool: list_attachments', 'done', 676),
      step('AI call'),
      step('Tool: read_email'),
      step('Tool: detect_headings'),
      step('Tool: lookup_price_list'),
    ])
    expect(steps.map((s) => [s.name, s.status, s.summary])).toEqual([
      [
        'Checked the attachments',
        'done',
        'Did not work at first, worked on the 3rd try',
      ],
      ['Read the email', 'done', null],
      ['Found the headings', 'done', null],
      ['Looked up the price list', 'done', null],
    ])
    expect(steps[0].durationMs).toBe(60676)
    expect(customerSteps([step('AI call'), step('AI call')])[0].name).toBe(
      'AI worked on it',
    )
  })

  it('shows the tokens a run used', () => {
    expect(tokenText({ inputTokens: 4850, outputTokens: 910 })).toBe(
      '5,760 (4,850 in · 910 out)',
    )
    expect(tokenText({ inputTokens: null, outputTokens: null })).toBe('')
  })

  it('formats durations', () => {
    expect(formatDuration(850)).toBe('850 ms')
    expect(formatDuration(18400)).toBe('18.4 s')
    expect(formatDuration(125000)).toBe('2 min 5 s')
    expect(formatDuration(null)).toBe('')
  })
})
