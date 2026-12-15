// @vitest-environment jsdom
//
// The schema-driven agent result view and the node tab on the P2-0 fixtures:
// succeeded (qualify), review, failed, needs_ocr, empty, plus variants/compare
// on sample data and the re-run confirmation gated by the `edit` action.
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderWithProviders } from '@/test-utils/renderWithProviders'
import AgentNodeTab from './AgentNodeTab'
import AgentResultView from './AgentResultView'
import { envelope, instanceRuns, versionSummary } from './fixtures'

const api = vi.hoisted(() => ({
  rerunAgent: vi.fn(),
  getAgentBuilderStatus: vi.fn(),
  getAgentRunRecord: vi.fn(async () => ({ run: { id: 'x' } })),
  getAgentVersionSummary: vi.fn(),
}))

// Fully mocked: the real module pulls in axios and the env check.
vi.mock('@/api/v6/agentRuns', () => ({ ...api }))
vi.mock('@/components/base/toast/showToast', () => ({ default: vi.fn() }))
// The real Icon loads icon data on a timer that can fire after jsdom is torn down ("window is not defined"); these tests do not look at icons.
vi.mock('@iconify/react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@iconify/react')>()),
  Icon: () => <span />,
}))

const qSummary = versionSummary('ftl-qualify')
const schema = qSummary.output_schema as never
const statusMap = (qSummary.display as { status_map: never }).status_map

beforeEach(() => {
  api.getAgentBuilderStatus.mockResolvedValue({
    enabled: true,
    permissions: ['view', 'edit'],
    tenantAllowed: true,
  })
  api.getAgentVersionSummary.mockResolvedValue(qSummary)
  api.rerunAgent.mockResolvedValue({
    data: { attempt: 2, moved: false, runId: 'r2', status: 'running' },
    error: '',
  })
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('AgentResultView', () => {
  it('qualify: sections, decision, tables with evidence, rule chips, warnings with rule ids', () => {
    renderWithProviders(
      <AgentResultView
        run={envelope('ftl-qualify.qualify')}
        schema={schema}
        statusMap={statusMap}
      />,
    )
    for (const title of [
      'Decision',
      'Matched items',
      'Excluded items',
      'Reasoning',
      'Request',
    ])
      expect(screen.getByRole('region', { name: title })).toBeTruthy()
    const matched = screen.getByRole('table', { name: 'Matched items' })
    expect(
      within(matched)
        .getAllByRole('columnheader')
        .map((h) => h.textContent),
    ).toContain('Catalog ref')
    expect(within(matched).getByText('WG_TEST_GOVERNOR_LH')).toBeTruthy()
    // evidence quote under the row
    expect(
      screen.getByText('Provide 4 new overspeed governors, LH, for cars 1-4.'),
    ).toBeTruthy()
    // rule chip and the warning with its rule id
    expect(screen.getAllByText('QUAL-1').length).toBeGreaterThan(0)
    const warn = screen.getByRole('region', { name: 'Warnings and holds' })
    expect(within(warn).getByText('FTL-SIZE')).toBeTruthy()
    // confidence is a percent, the hidden insight is not drawn as a field
    expect(screen.getByText('92%')).toBeTruthy()
    expect(screen.queryByText('AI insight')).toBeNull()
  })

  it('works without a schema (layout inferred)', () => {
    renderWithProviders(
      <AgentResultView run={envelope('ftl-qualify.qualify')} />,
    )
    expect(screen.getByRole('table', { name: 'Matched items' })).toBeTruthy()
  })

  it('review: no accepted output, shows the validator errors with rule ids', () => {
    renderWithProviders(
      <AgentResultView
        run={envelope('ftl-qualify.review-after-repairs')}
        schema={schema}
      />,
    )
    expect(screen.getByRole('status').textContent).toContain(
      'a person needs to review',
    )
    expect(screen.getByText('FTL-RULE-EXISTS')).toBeTruthy()
    expect(screen.queryByRole('table')).toBeNull()
  })

  it('needs_review outcome with unreadable attachment shows the flag', () => {
    renderWithProviders(
      <AgentResultView
        run={envelope('ftl-qualify.needs_review')}
        schema={schema}
        statusMap={statusMap}
      />,
    )
    expect(screen.getByText('Attachment not readable')).toBeTruthy()
    expect(screen.getAllByText('REV-2').length).toBeGreaterThan(0)
  })

  it('failed: alert with the error, no sections', () => {
    renderWithProviders(
      <AgentResultView run={envelope('ftl-qualify.failed')} schema={schema} />,
    )
    expect(screen.getByRole('alert').textContent).toContain('model_timeout')
  })

  it('failed: no Retry button unless the caller allows a retry', () => {
    renderWithProviders(
      <AgentResultView run={envelope('ftl-qualify.failed')} schema={schema} />,
    )
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
  })

  it('failed: Retry sits in the error box and calls onRetry', () => {
    const onRetry = vi.fn()
    renderWithProviders(
      <AgentResultView
        run={envelope('ftl-qualify.failed')}
        schema={schema}
        onRetry={onRetry}
      />,
    )
    fireEvent.click(
      within(screen.getByRole('alert')).getByRole('button', { name: 'Retry' }),
    )
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('running: live status', () => {
    renderWithProviders(
      <AgentResultView run={envelope('ftl-qualify.running')} schema={schema} />,
    )
    expect(screen.getByRole('status').textContent).toContain('working')
  })

  it('needs_ocr: the scanned document is a warning chip and a status chip in the table', () => {
    const dp = versionSummary('document-preparation')
    renderWithProviders(
      <AgentResultView
        run={envelope('document-preparation.needs_ocr')}
        schema={dp.output_schema as never}
      />,
    )
    const attention = screen.getByRole('region', { name: 'Attention' })
    expect(within(attention).getByText('scan.pdf')).toBeTruthy()
    const docs = screen.getByRole('table', { name: 'Documents' })
    expect(within(docs).getByText('Needs OCR')).toBeTruthy()
  })

  it('variants: one tab per item, Compare marks the rows that differ', () => {
    const run = {
      ...envelope('ftl-qualify.qualify'),
      output: {
        quotes: [
          { lead_time: '4 weeks', name: 'Quote 1', total: 1200 },
          { lead_time: '4 weeks', name: 'Quote 2', total: 1500 },
        ],
      },
    }
    const variantSchema = {
      properties: {
        quotes: {
          'items': {
            properties: { lead_time: {}, name: {}, total: {} },
            type: 'object',
          },
          'type': 'array',
          'x-display': {
            columns: [
              { label: 'Total', path: 'total' },
              { label: 'Lead time', path: 'lead_time' },
            ],
            layout: 'tabs',
            section: 'Options',
          },
        },
      },
    }
    renderWithProviders(
      <AgentResultView run={run} schema={variantSchema as never} />,
    )
    const tabs = screen.getAllByRole('tab')
    expect(tabs.map((t) => t.textContent)).toEqual(['Quote 1', 'Quote 2'])
    expect(tabs[0].getAttribute('aria-selected')).toBe('true')
    fireEvent.click(tabs[1])
    expect(tabs[1].getAttribute('aria-selected')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: 'Compare' }))
    const table = screen.getByRole('table')
    const rows = within(table).getAllByRole('row')
    const differing = rows.filter(
      (r) => r.getAttribute('data-differs') === 'true',
    )
    expect(differing).toHaveLength(1) // total differs, lead time does not
    expect(differing[0].textContent).toContain('Total')
    expect(
      screen
        .getByRole('button', { name: 'Single view' })
        .getAttribute('aria-pressed'),
    ).toBe('true')
  })

  it('editable table offers the ticket form', () => {
    const onOpenForm = vi.fn()
    renderWithProviders(
      <AgentResultView
        run={envelope('ftl-qualify.qualify')}
        schema={schema}
        onOpenForm={onOpenForm}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Edit in the form' }))
    expect(onOpenForm).toHaveBeenCalled()
  })
})

describe('AgentNodeTab', () => {
  const run = instanceRuns()[1]
  const base = {
    activityId: 'act_qualify',
    instanceId: 'inst-1',
    nodeIsCurrent: false,
    nodeName: 'Qualify',
    workflowId: 'wf-1',
  }

  it('shows the result and loads the schema for the run version', async () => {
    renderWithProviders(<AgentNodeTab {...base} run={run} />)
    // A qualify agent's run (run.agent) is drawn with the legacy Qualify screen.
    await waitFor(() =>
      expect(screen.getAllByText(/Matched Items/).length).toBeGreaterThan(0),
    )
    expect(screen.getByText('QUALIFY')).toBeTruthy()
    // The run item carries the version id, so the lookup can skip the versions list.
    expect(api.getAgentVersionSummary).toHaveBeenCalledWith(
      'ftl-qualify',
      1,
      run.versionId,
    )
    expect(run.versionId).toBeTruthy()
  })

  it('empty: no run and not the current step', () => {
    renderWithProviders(<AgentNodeTab {...base} />)
    expect(screen.getByRole('status').textContent).toContain(
      'has not produced a result',
    )
  })

  it('empty on the current step says it is starting', () => {
    renderWithProviders(<AgentNodeTab {...base} nodeIsCurrent />)
    expect(screen.getByRole('status').textContent).toContain('is starting')
  })

  it('re-run: confirmation first, then the endpoint with confirmMove only on the current step', async () => {
    renderWithProviders(<AgentNodeTab {...base} run={run} nodeIsCurrent />)
    const button = await screen.findByRole('button', { name: 'Re-run' })
    await waitFor(() =>
      expect((button as HTMLButtonElement).disabled).toBe(false),
    )
    fireEvent.click(button)
    expect(api.rerunAgent).not.toHaveBeenCalled()
    const dialog = await screen.findByRole('alertdialog')
    fireEvent.click(
      within(dialog).getByLabelText(
        'Also move the request on with the new result',
      ),
    )
    fireEvent.click(within(dialog).getByRole('button', { name: 'Re-run' }))
    await waitFor(() =>
      expect(api.rerunAgent).toHaveBeenCalledWith('wf-1', 'inst-1', {
        activityId: 'act_qualify',
        confirmMove: true,
        excludeDocIds: [],
        newDocIds: [],
      }),
    )
  })

  it('re-run is not offered without the edit action, or on a view-only ticket', async () => {
    api.getAgentBuilderStatus.mockResolvedValue({
      enabled: true,
      permissions: ['view'],
      tenantAllowed: true,
    })
    renderWithProviders(<AgentNodeTab {...base} run={run} />)
    await waitFor(() => expect(api.getAgentBuilderStatus).toHaveBeenCalled())
    expect(screen.queryByRole('button', { name: 'Re-run' })).toBeNull()
  })

  describe('Retry on a failed step', () => {
    const failed = { ...run, run: envelope('ftl-qualify.failed') }

    it('is offered when the request waits at the failed step, and re-runs it and moves on', async () => {
      renderWithProviders(<AgentNodeTab {...base} run={failed} nodeIsCurrent />)
      fireEvent.click(await screen.findByRole('button', { name: 'Retry' }))
      await waitFor(() =>
        expect(api.rerunAgent).toHaveBeenCalledWith('wf-1', 'inst-1', {
          activityId: 'act_qualify',
          confirmMove: true,
          excludeDocIds: [],
          newDocIds: [],
        }),
      )
    })

    it('is not offered once the request has moved on from the step', async () => {
      renderWithProviders(<AgentNodeTab {...base} run={failed} />)
      await screen.findByRole('alert')
      expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
    })

    it('is not offered without the edit action', async () => {
      api.getAgentBuilderStatus.mockResolvedValue({
        enabled: true,
        permissions: ['view'],
        tenantAllowed: true,
      })
      renderWithProviders(<AgentNodeTab {...base} run={failed} nodeIsCurrent />)
      await waitFor(() => expect(api.getAgentBuilderStatus).toHaveBeenCalled())
      expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
    })

    it('is not offered for a step that succeeded', async () => {
      renderWithProviders(<AgentNodeTab {...base} run={run} nodeIsCurrent />)
      await waitFor(() => expect(api.getAgentBuilderStatus).toHaveBeenCalled())
      expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
    })
  })

  it('shows no run card or Run details button', async () => {
    renderWithProviders(<AgentNodeTab {...base} run={run} />)
    await waitFor(() => expect(api.getAgentBuilderStatus).toHaveBeenCalled())
    expect(screen.queryByRole('region', { name: 'Agent run' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Run details' })).toBeNull()
  })
})
