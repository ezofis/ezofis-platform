// @vitest-environment jsdom
//
// A node whose display.renderer is "quote-form" draws the quote screen (the legacy Quote components) over the form the mapper wrote:
// Quote cards, the editable line items with totals, the Re-quote banner and the Quote Total in the tab header. Other nodes are unchanged.
import { cleanup, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderWithProviders } from '@/test-utils/renderWithProviders'
import AgentNodeTab from './AgentNodeTab'
import { instanceRuns, versionSummary } from './fixtures'

const api = vi.hoisted(() => ({
  rerunAgent: vi.fn(),
  getAgentBuilderStatus: vi.fn(),
  getAgentRunLive: vi.fn(async () => null),
  getAgentRunRecord: vi.fn(),
  getAgentVersionSummary: vi.fn(),
}))
vi.mock('@/api/v6/agentRuns', () => ({ ...api }))
vi.mock('@/components/base/toast/showToast', () => ({ default: vi.fn() }))
vi.mock('@iconify/react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@iconify/react')>()),
  Icon: () => <span />,
}))

const col = (id: string, label: string, type = 'SHORT_TEXT') => ({
  id,
  label,
  name: label,
  type,
})
const field = (id: string, label: string, type: string, extra = {}) => ({
  id,
  jsonId: id,
  label,
  name: label,
  type,
  ...extra,
})
const workflow = {
  formJson: {
    panels: [
      {
        fields: [
          field('t1', 'Line Item', 'TABLE', {
            settings: {
              specific: {
                tableColumns: [
                  col('c-prod', 'Product'),
                  col('c-desc', 'Description'),
                  col('c-qty', 'Qty', 'NUMBER'),
                  col('c-price', 'Price', 'NUMBER'),
                  col('c-disc', 'Discount', 'NUMBER'),
                ],
              },
            },
          }),
          field('f-sub', 'Subtotal', 'NUMBER'),
          field('f-hst', 'HST', 'NUMBER'),
          field('f-frt', 'Freight', 'NUMBER'),
          field('f-rem', 'Remarks', 'LONG_TEXT'),
        ],
      },
    ],
  },
}
const block = {
  id: 'agb-quote',
  type: 'AGENT',
  settings: {
    agentNode: {
      display: { renderer: 'quote-form', tabTitle: 'Quote Estimator' },
    },
  },
}
const quoteRun = (() => {
  const base = instanceRuns()[1]
  return {
    ...base,
    activityId: 'agb-quote',
    run: {
      ...base.run,
      output: {
        quotes: [
          {
            discount: 0,
            freight: 0,
            hst: 130,
            lines: [
              {
                code: 'SGV2_DOOR_OP',
                description: 'Door operator',
                line_no: 1,
                line_total: 1000,
                needs_engineering_review: true,
                note: 'door hand as written',
                qty: 1,
                unit_price: 1000,
              },
            ],
            status: 'generated',
            subtotal: 1000,
            total: 1130,
            variant: 1,
          },
          {
            reason: 'No valid third option',
            status: 'no_valid_option',
            variant: 3,
          },
        ],
        release_status: 'REVIEW',
      },
    },
  }
})()

const base = {
  activityId: 'agb-quote',
  instanceId: 'inst-1',
  nodeIsCurrent: true,
  nodeName: 'Quote Estimator',
  workflowId: 'wf-1',
}

beforeEach(() => {
  api.getAgentBuilderStatus.mockResolvedValue({
    enabled: true,
    permissions: ['view', 'edit'],
    tenantAllowed: true,
  })
  api.getAgentVersionSummary.mockResolvedValue(versionSummary('ftl-qualify'))
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('quote-form renderer', () => {
  it('draws the quote screen over the form, with the Re-quote banner and the Quote Total', async () => {
    const onFieldChange = vi.fn()
    renderWithProviders(
      <AgentNodeTab
        {...base}
        agentBlock={block}
        rawWorkflowData={workflow}
        requestData={{ formData: {} }}
        run={quoteRun as never}
        formView={{
          formModel: {
            'f-hst': 130,
            'f-sub': 1000,
            't1': [
              {
                Description: 'Door operator',
                Discount: 0,
                Price: 1000,
                Product: 'SGV2_DOOR_OP',
                Qty: 1,
              },
            ],
          },
          onFieldChange,
        }}
      />,
    )
    expect(
      await screen.findByText(/Need a fresh price\? Run the Quote Agent again/),
    ).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Re-quote' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Re-run' })).toBeNull()
    await waitFor(() =>
      expect(screen.getAllByText(/Quote 1/).length).toBeGreaterThan(0),
    )
    expect(screen.getAllByText(/SGV2_DOOR_OP/).length).toBeGreaterThan(0)
    await waitFor(() =>
      expect(screen.getByTestId('quote-total').textContent).toContain(
        '1,130.00',
      ),
    )
    // the red flag of a line the agent marked for engineering review, with its note
    await waitFor(() =>
      expect(
        screen.getAllByText(/needs engineering review/i).length,
      ).toBeGreaterThan(0),
    )
    // no raw JSON anywhere on the screen
    expect(document.body.textContent).toContain('door hand as written')
    expect(document.body.textContent).not.toMatch(/[{]\s*"/)
  })

  it('a node without the setting keeps the standard result view and Re-run button', async () => {
    renderWithProviders(
      <AgentNodeTab
        {...base}
        formView={{ formModel: {} }}
        rawWorkflowData={workflow}
        requestData={{}}
        run={quoteRun as never}
        agentBlock={{
          id: 'agb-quote',
          type: 'AGENT',
          settings: { agentNode: { display: {} } },
        }}
      />,
    )
    expect(await screen.findByRole('button', { name: 'Re-run' })).toBeTruthy()
    expect(screen.queryByText(/Need a fresh price/)).toBeNull()
    expect(screen.queryByTestId('quote-total')).toBeNull()
  })
})
