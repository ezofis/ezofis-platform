// @vitest-environment jsdom
import { i18n } from '@lingui/core'
import { I18nProvider } from '@lingui/react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { sharePortalLink } from '@/api/v6/portalJson'
import showToast from '@/components/base/toast/showToast'
import PortalSharePanel from './PortalSharePanel'

vi.mock('@/api/v6/portalJson', () => ({
  sharePortalLink: vi.fn().mockResolvedValue({
    data: { failed: [], sent: [] },
    error: '',
  }),
}))
vi.mock('@/api/v6/user', () => ({
  getUsersUncancelled: vi.fn().mockResolvedValue({
    data: [
      { email: 'Staff@example.com', role: 'TenantUser' },
      { email: 'guest@example.com', role: 'ExternalUser' },
      ...[1, 2, 3, 4, 5, 6].map((n) => ({
        email: `many${n}@example.org`,
        role: 'ExternalUser',
      })),
    ],
    error: '',
  }),
}))
vi.mock('@/components/base/toast/showToast', () => ({ default: vi.fn() }))
vi.mock('@/components/base/button/Button', () => ({
  default: ({
    disabled,
    label,
    onClick,
  }: {
    disabled?: boolean
    label: string
    onClick: () => void
  }) => (
    <button disabled={disabled} type='button' onClick={onClick}>
      {label}
    </button>
  ),
}))
vi.mock('@/components/base/button/CloseButton', () => ({
  default: () => null,
}))
vi.mock('@/components/base/icon/Icon', () => ({ default: () => null }))
vi.mock('@/components/base/inputs/InputCheckbox', () => ({
  default: ({
    checked,
    onChange,
  }: {
    checked: boolean
    onChange: () => void
  }) => <input checked={checked} type='checkbox' onChange={onChange} />,
}))
vi.mock('@/components/base/inputs/InputText', () => ({
  default: ({
    value,
    onChange,
    onKeyDown,
  }: {
    value: string
    onChange: (value: string) => void
    onKeyDown: (event: unknown) => void
  }) => (
    <input
      aria-label='email'
      value={value}
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={onKeyDown}
    />
  ),
}))
vi.mock('@/components/base/inputs/InputTextarea', () => ({
  default: () => null,
}))
vi.mock('@/pages/settings/components/mcp/copyText', () => ({
  default: vi.fn(),
}))

beforeAll(() => {
  i18n.loadAndActivate({ locale: 'en', messages: {} })
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

const renderPanel = () =>
  render(
    <I18nProvider i18n={i18n}>
      <PortalSharePanel
        link={{ id: '1', name: 'Portal', url: 'https://example.com/p/1' }}
        onClose={() => {}}
      />
    </I18nProvider>,
  )

const search = (value: string) =>
  fireEvent.change(screen.getByLabelText('email'), { target: { value } })

const type = (email: string) => {
  search(email)
  fireEvent.keyDown(screen.getByLabelText('email'), { key: 'Enter' })
}

// Lets the mocked user list arrive
const usersLoaded = () => act(async () => {})

describe('PortalSharePanel', () => {
  it('suggests external users only and refuses internal addresses', async () => {
    renderPanel()
    await usersLoaded()
    // Nothing is listed until something is typed
    expect(screen.queryByText('guest@example.com')).toBeNull()
    search('example')
    await screen.findByText('guest@example.com')
    expect(screen.queryByText('staff@example.com')).toBeNull()

    type('staff@example.com')

    expect(screen.queryByRole('checkbox', { checked: true })).toBeNull()
    expect(showToast).toHaveBeenCalledWith(
      expect.objectContaining({ variant: 'error' }),
    )
  })

  it('suggests at most five addresses', async () => {
    renderPanel()
    await usersLoaded()
    search('many')

    expect(screen.getAllByRole('checkbox')).toHaveLength(5)
  })

  it('sends to the chosen and typed addresses', async () => {
    renderPanel()
    search('guest')
    fireEvent.click(await screen.findByText('guest@example.com'))
    type('New@example.com')
    // Typed but not entered yet
    search('last@example.com')

    fireEvent.click(screen.getByText('Share'))

    await vi.waitFor(() =>
      expect(sharePortalLink).toHaveBeenCalledWith({
        message: '',
        portalId: 1,
        recipients: [
          'guest@example.com',
          'new@example.com',
          'last@example.com',
        ],
      }),
    )
  })
})
