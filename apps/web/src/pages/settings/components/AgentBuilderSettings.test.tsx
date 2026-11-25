// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadContractFixture } from '@/test-utils/contractFixtures'
import { renderWithProviders } from '@/test-utils/renderWithProviders'

const mocks = vi.hoisted(() => ({
  api: { get: vi.fn(), update: vi.fn() },
  toast: vi.fn(),
}))

vi.mock('@/api/axios', () => ({ axiosV6: {} }))
vi.mock('@/components/base/icon/Icon', () => ({ default: () => null }))
vi.mock('@iconify/react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@iconify/react')>()),
  Icon: () => null,
}))
vi.mock('@/components/base/toast/showToast', () => ({ default: mocks.toast }))
vi.mock('./SettingsPageHeader', () => ({ default: () => null }))
vi.mock('@/api/v6/agentSettings', async (orig) => {
  const real = await orig<typeof import('@/api/v6/agentSettings')>()
  return { ...real, agentSettingsApi: mocks.api }
})

import { normalizeSettings, toSettingsError } from '@/api/v6/agentSettings'
import AgentBuilderSettings from './AgentBuilderSettings'
import { settingsPatch } from './agentBuilderSettingsModel'

const fx = (name: string) =>
  normalizeSettings(loadContractFixture(`settings/${name}`))

const renderPage = (onOpenRoles?: () => void) =>
  renderWithProviders(
    <AgentBuilderSettings onBack={() => undefined} onOpenRoles={onOpenRoles} />,
  )

beforeEach(() => {
  mocks.api.get.mockResolvedValue(fx('settings.get.json'))
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('settingsPatch', () => {
  const saved = fx('settings.get.json')
  const same = {
    correctDecisions: 90,
    gateEnabled: false,
    importantCases: 100,
    minCases: 5,
  }

  it('is empty when nothing changed', () => {
    expect(settingsPatch(saved, same)).toEqual({})
  })

  it('sends only the changed fields, rates as 0 to 1', () => {
    expect(
      settingsPatch(saved, {
        ...same,
        correctDecisions: 95,
        gateEnabled: true,
        minCases: '8',
      }),
    ).toEqual({ correct_decisions: 0.95, gate_enabled: true, min_cases: 8 })
  })

  it('sends null for an emptied field (back to the default)', () => {
    expect(settingsPatch(saved, { ...same, importantCases: '' })).toEqual({
      important_cases: null,
    })
  })
})

describe('AgentBuilderSettings', () => {
  it('shows the rules as percentages and the banner for agents without the gate', async () => {
    renderPage()
    expect(await screen.findByLabelText('Correct decisions')).toBeTruthy()
    expect(
      (screen.getByLabelText('Correct decisions') as HTMLInputElement).value,
    ).toBe('90%')
    expect(
      (
        screen.getByLabelText(
          'Test cases for a first version',
        ) as HTMLInputElement
      ).value,
    ).toBe('5')
    expect(
      screen.getByTestId('agent-settings-without-gate').textContent,
    ).toContain('2 agents')
    expect(screen.queryByTestId('agent-settings-read-only')).toBeNull()
    expect(
      (screen.getByTestId('agent-settings-save') as HTMLButtonElement).disabled,
    ).toBe(true)
  })

  it('is read-only with a notice for people who cannot change it', async () => {
    mocks.api.get.mockResolvedValue(fx('settings.get.viewer.json'))
    renderPage()
    expect(await screen.findByTestId('agent-settings-read-only')).toBeTruthy()
    expect(
      (screen.getByLabelText('Correct decisions') as HTMLInputElement).disabled,
    ).toBe(true)
    expect(screen.queryByTestId('agent-settings-save')).toBeNull()
  })

  it('saves the changed values and shows the recent changes', async () => {
    mocks.api.update.mockResolvedValue(fx('settings.put.response.json'))
    renderPage()
    fireEvent.click(await screen.findByRole('switch'))
    fireEvent.click(screen.getByTestId('agent-settings-save'))
    await waitFor(() =>
      expect(mocks.api.update).toHaveBeenCalledWith({ gate_enabled: true }),
    )
    expect(await screen.findByTestId('agent-settings-changes')).toBeTruthy()
    expect(mocks.toast).toHaveBeenCalledWith(
      expect.objectContaining({ variant: 'success' }),
    )
  })

  it('shows the server issue next to the field when a value is refused', async () => {
    mocks.api.update.mockRejectedValue(
      toSettingsError({
        response: {
          data: loadContractFixture('settings/error.invalid.json'),
          status: 422,
        },
      }),
    )
    renderPage()
    fireEvent.click(await screen.findByRole('switch'))
    fireEvent.click(screen.getByTestId('agent-settings-save'))
    expect(await screen.findByText(/Use a number between 0 and 1/)).toBeTruthy()
  })

  it('links to the roles screen when given', async () => {
    const onOpenRoles = vi.fn()
    renderPage(onOpenRoles)
    fireEvent.click(await screen.findByText('Open Roles & Permissions'))
    expect(onOpenRoles).toHaveBeenCalled()
  })
})
