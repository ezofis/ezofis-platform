import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderWithProviders } from '@/test-utils/renderWithProviders'

const api = vi.hoisted(() => ({ get: vi.fn(), publish: vi.fn() }))

// Icons load over the network after a test ends; the repo stubs them in tests.
vi.mock('@/components/base/icon/Icon', () => ({ default: () => null }))
vi.mock('@/api/v6/agentReadiness', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  publishAgentVersion: api.publish,
  getPublishReadiness: api.get,
}))

import { normalizeReadiness } from '@/api/v6/agentReadiness'
import GateBar from './GateBar'

const contract = (name: string) =>
  JSON.parse(
    readFileSync(
      resolve(
        process.cwd(),
        '../../contracts/agent-builder/fixtures/evaluation',
        name,
      ),
      'utf8',
    ),
  )

const onGoToTab = vi.fn()
const onPublished = vi.fn()
const renderBar = (canPublish = true) =>
  renderWithProviders(
    <GateBar
      canPublish={canPublish}
      slug='toy'
      onGoToTab={onGoToTab}
      onPublished={onPublished}
    />,
  )

beforeEach(() => vi.resetAllMocks())
afterEach(cleanup)

describe('normalizeReadiness (contract fixtures)', () => {
  it('reads the three states as the server wrote them', () => {
    const blocked = normalizeReadiness(contract('readiness.blocked.json'))
    expect(blocked.state).toBe('blocked')
    expect(blocked.canPublish).toBe(false)
    expect(blocked.reasons[0]).toMatchObject({
      action: 'fix_cases',
      code: 'correct_decisions_low',
    })
    const passing = normalizeReadiness(contract('readiness.passing.json'))
    expect(passing).toMatchObject({ canPublish: true, gateEnabled: true })
    expect(passing.version?.number).toBe(4)
    const published = normalizeReadiness(contract('readiness.published.json'))
    expect(published.state).toBe('published')
  })

  it('never allows publishing from a state other than passing', () => {
    const odd = normalizeReadiness({ can_publish: true, state: 'blocked' })
    expect(odd.canPublish).toBe(false)
    expect(normalizeReadiness({ state: 'weird' }).state).toBe('blocked')
  })
})

describe('GateBar', () => {
  it('blocked: shows the server reasons, Publish is off, the action opens Evaluation', async () => {
    api.get.mockResolvedValue(
      normalizeReadiness(contract('readiness.blocked.json')),
    )
    renderBar()
    const bar = await screen.findByTestId('agent-gate-bar')
    expect(bar.dataset.state).toBe('blocked')
    expect(
      screen.getByText('Not ready to publish: 1 thing to fix.'),
    ).toBeTruthy()
    expect(screen.getByText(/at least 90% is needed/)).toBeTruthy()
    expect(
      screen.getByRole('button', { name: 'Publish' }).hasAttribute('disabled'),
    ).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Fix it' }))
    expect(onGoToTab).toHaveBeenCalledWith('evaluation')
    expect(api.get).toHaveBeenCalledWith('toy')
  })

  it('passing: Publish sends the version id and reports back', async () => {
    const passing = normalizeReadiness(contract('readiness.passing.json'))
    api.get.mockResolvedValue(passing)
    api.publish.mockResolvedValue(undefined)
    renderBar()
    fireEvent.click(await screen.findByRole('button', { name: 'Publish' }))
    await waitFor(() => expect(onPublished).toHaveBeenCalled())
    expect(api.publish).toHaveBeenCalledWith(passing.version?.id)
    // The bar reads readiness again after publishing.
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2))
  })

  it('a refused publish says nothing went live', async () => {
    api.get.mockResolvedValue(
      normalizeReadiness(contract('readiness.passing.json')),
    )
    api.publish.mockRejectedValue(new Error('409'))
    renderBar()
    fireEvent.click(await screen.findByRole('button', { name: 'Publish' }))
    expect(await screen.findByText(/Nothing went live/)).toBeTruthy()
    expect(onPublished).not.toHaveBeenCalled()
  })

  it('published: shows no bar', async () => {
    api.get.mockResolvedValue(
      normalizeReadiness(contract('readiness.published.json')),
    )
    renderBar()
    await waitFor(() => expect(api.get).toHaveBeenCalled())
    await waitFor(() =>
      expect(screen.queryByTestId('agent-gate-loading')).toBeNull(),
    )
    expect(screen.queryByTestId('agent-gate-bar')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Publish' })).toBeNull()
  })

  it('shows a banner when the gate is off for this agent', async () => {
    const raw = { ...contract('readiness.passing.json'), gate_enabled: false }
    api.get.mockResolvedValue(normalizeReadiness(raw))
    renderBar()
    expect(await screen.findByTestId('agent-gate-off')).toBeTruthy()
  })

  it('people without edit rights see the state but no Publish', async () => {
    api.get.mockResolvedValue(
      normalizeReadiness(contract('readiness.passing.json')),
    )
    renderBar(false)
    await screen.findByTestId('agent-gate-bar')
    expect(screen.queryByRole('button', { name: 'Publish' })).toBeNull()
    expect(screen.queryByTestId('agent-gate-off')).toBeNull()
  })

  it('a failed check offers Try again', async () => {
    api.get.mockRejectedValueOnce(new Error('down'))
    renderBar()
    expect(await screen.findByText(/Could not check whether/)).toBeTruthy()
    api.get.mockResolvedValue(
      normalizeReadiness(contract('readiness.published.json')),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() =>
      expect(screen.queryByText(/Could not check whether/)).toBeNull(),
    )
  })
})
