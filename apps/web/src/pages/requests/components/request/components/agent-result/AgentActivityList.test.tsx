// @vitest-environment jsdom
import { act, cleanup, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderWithProviders } from '@/test-utils/renderWithProviders'
import AgentActivityList, { MAX_VISIBLE_LINES } from './AgentActivityList'
import { formatElapsed } from './formatElapsed'

vi.mock('@iconify/react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@iconify/react')>()),
  Icon: ({ icon }: { icon: string }) => <span data-icon={icon} />,
}))

beforeEach(() => vi.useFakeTimers({ now: new Date('2026-11-15T10:00:12Z') }))
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('formatElapsed', () => {
  it('reads 4s and 1m 05s', () => {
    expect(formatElapsed(4000)).toBe('4s')
    expect(formatElapsed(65_000)).toBe('1m 05s')
    expect(formatElapsed(0)).toBe('1s')
  })
})

describe('AgentActivityList', () => {
  const steps = [
    { kind: 'model_call', label: 'Thinking', ms: 4000 },
    { kind: 'tool_call', label: 'Reading rfq.pdf (page 3)', ms: 12 },
    { kind: 'current', label: "Searching catalog for 'door operator'" },
  ]

  it('ticks the finished steps with their time and spins on the current one', () => {
    renderWithProviders(
      <AgentActivityList
        name='FTL Qualify'
        startedAt='2026-11-15T10:00:00Z'
        steps={steps}
      />,
    )
    expect(screen.getByText('FTL Qualify')).toBeTruthy()
    expect(screen.getByText('is working')).toBeTruthy()
    expect(screen.getByText(/· 12s/)).toBeTruthy()
    const items = screen.getAllByRole('listitem')
    expect(items.map((i) => i.getAttribute('data-state'))).toEqual([
      'done',
      'done',
      'current',
    ])
    expect(items[0].querySelector('[data-icon="tabler:check"]')).toBeTruthy()
    expect(items[0].textContent).toContain('4s')
    expect(items[2].querySelector('[data-icon="tabler:loader-2"]')).toBeTruthy()
    expect(items[2].textContent).toContain(
      "Searching catalog for 'door operator'…",
    )
  })

  it('counts the current step from when it was first seen, on the page clock', () => {
    renderWithProviders(
      <AgentActivityList
        name='FTL Qualify'
        startedAt='2026-11-15T10:00:00Z'
        steps={steps}
      />,
    )
    act(() => {
      vi.advanceTimersByTime(7000)
    })
    const current = screen.getAllByRole('listitem')[2]
    expect(current.textContent).toContain('7s')
    expect(screen.getByText(/· 19s/)).toBeTruthy()
  })

  it('shows "Starting" while no step is there yet, and no clock without a start time', () => {
    renderWithProviders(
      <AgentActivityList name='Document Preparation' steps={[]} />,
    )
    expect(screen.getByText(/^Starting…/)).toBeTruthy()
    expect(screen.queryByText(/·/)).toBeNull()
  })

  it('shows only the newest four lines: older ones roll out and the current one is always last', () => {
    const many = [
      ...Array.from({ length: 9 }, (_, i) => ({
        kind: 'tool_call',
        label: `Step ${i + 1}`,
        ms: 1000,
      })),
      { kind: 'current', label: 'Thinking' },
    ]
    renderWithProviders(
      <AgentActivityList
        name='Quote Estimator'
        startedAt='2026-11-15T10:00:00Z'
        steps={many}
      />,
    )
    const items = screen.getAllByRole('listitem')
    expect(items).toHaveLength(MAX_VISIBLE_LINES)
    expect(MAX_VISIBLE_LINES).toBe(4)
    expect(items.map((i) => i.textContent)).toEqual([
      expect.stringContaining('Step 7'),
      expect.stringContaining('Step 8'),
      expect.stringContaining('Step 9'),
      expect.stringContaining('Thinking…'),
    ])
    expect(screen.queryByText(/Step 6/)).toBeNull()
    // the header clock still counts the whole run
    expect(screen.getByText(/· 12s/)).toBeTruthy()
    expect(items[3].getAttribute('data-state')).toBe('current')
  })

  it('shows every line while there are four or fewer', () => {
    renderWithProviders(
      <AgentActivityList
        name='Quote Estimator'
        steps={[
          { kind: 'model_call', label: 'Thinking', ms: 1000 },
          { kind: 'current', label: 'Starting' },
        ]}
      />,
    )
    expect(screen.getAllByRole('listitem')).toHaveLength(2)
  })
})
