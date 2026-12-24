// @vitest-environment jsdom
//
// Staff console → Tenants with the API mocked: the list, the search filter, and the confirm-then-suspend step.
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StaffTenantRow } from '@/api/v6/staff'
import { renderWithProviders } from '@/test-utils/renderWithProviders'
import TenantListSection from './TenantListSection'

const api = vi.hoisted(() => ({
  createStaffTenant: vi.fn(),
  listStaffTenants: vi.fn(),
  getGatewayTenants: vi.fn(),
  setStaffTenantActive: vi.fn(),
}))
vi.mock('@/api/v6/staff', () => api)
vi.mock('@/components/base/toast/showToast', () => ({ default: vi.fn() }))
vi.mock('@/components/base/icon/Icon', () => ({ default: () => null }))

const row = (over: Partial<StaffTenantRow>): StaffTenantRow => ({
  active: true,
  createdAtUtc: '2026-12-01T00:00:00Z',
  environment: 'live',
  id: 'id-acme',
  name: 'Acme',
  owner: 'owner@example.com',
  protected: false,
  subscription: 'paid',
  users: 3,
  ...over,
})

const page = (items: StaffTenantRow[]) => ({
  items,
  page: 1,
  pageSize: 20,
  total: items.length,
})

describe('TenantListSection', () => {
  beforeEach(() => {
    api.listStaffTenants.mockResolvedValue(
      page([
        row({}),
        row({ active: false, id: 'id-old', name: 'Old Co' }),
        row({ id: 'id-admin', name: 'EZOFIS Admin', protected: true }),
      ]),
    )
    api.setStaffTenantActive.mockResolvedValue(row({ active: false }))
    api.getGatewayTenants.mockResolvedValue({ tenants: [] })
  })
  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('lists every tenant and marks suspended and protected ones', async () => {
    renderWithProviders(<TenantListSection />)
    expect(await screen.findByText('Acme')).toBeTruthy()
    expect(screen.getByText('Old Co')).toBeTruthy()
    expect(screen.getAllByText('Suspended').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Protected').length).toBeGreaterThan(0)
  })

  it('sends the search text to the list once the search box is opened', async () => {
    renderWithProviders(<TenantListSection />)
    await screen.findByText('Acme')
    fireEvent.click(screen.getByRole('button', { name: 'Search' }))
    fireEvent.change(
      screen.getByPlaceholderText('Search name, owner email or tenant id'),
      { target: { value: 'acme' } },
    )
    await waitFor(() =>
      expect(api.listStaffTenants).toHaveBeenLastCalledWith(
        expect.objectContaining({ search: 'acme' }),
      ),
    )
  })

  it('asks before suspending, then suspends', async () => {
    renderWithProviders(<TenantListSection />)
    await screen.findByText('Acme')
    fireEvent.click(
      screen.getByRole('button', { name: 'More actions for Acme' }),
    )
    fireEvent.click(await screen.findByText('Suspend'))
    expect(api.setStaffTenantActive).not.toHaveBeenCalled()
    expect(await screen.findByText('Suspend Acme?')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Suspend' }))
    await waitFor(() =>
      expect(api.setStaffTenantActive).toHaveBeenCalledWith('id-acme', false),
    )
  })
})

describe('New tenant', () => {
  beforeEach(() => {
    api.listStaffTenants.mockResolvedValue(page([row({})]))
    api.getGatewayTenants.mockResolvedValue({ tenants: [] })
    api.createStaffTenant.mockResolvedValue({
      environment: 'live',
      id: 'new-id',
      name: 'Globex',
      owner: 'boss@example.com',
      sandboxNote: null,
      sandboxStarted: false,
    })
  })
  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  const open = async () => {
    renderWithProviders(<TenantListSection />)
    await screen.findByText('Acme')
    fireEvent.click(screen.getByRole('button', { name: 'New tenant' }))
    await screen.findByRole(
      'button',
      { name: 'Create tenant' },
      { timeout: 4000 },
    )
  }
  const fill = (label: string, value: string) =>
    fireEvent.change(screen.getByLabelText(new RegExp(label)), {
      target: { value },
    })

  it('keeps Create disabled until the name, a valid email and an 8-character password are given', async () => {
    await open()
    const create = screen.getByRole('button', { name: 'Create tenant' })
    expect((create as HTMLButtonElement).disabled).toBe(true)
    fill('Tenant name', 'Globex')
    fill('Owner email', 'boss@example.com')
    fill('First password', 'short')
    expect((create as HTMLButtonElement).disabled).toBe(true)
    fill('First password', 'longenough1')
    await waitFor(() =>
      expect((create as HTMLButtonElement).disabled).toBe(false),
    )
  })

  it('sends the typed details once and reloads the list', async () => {
    await open()
    fill('Tenant name', 'Globex')
    fill('Owner email', 'boss@example.com')
    fill('First password', 'longenough1')
    fireEvent.click(screen.getByRole('button', { name: 'Create tenant' }))
    await waitFor(() => expect(api.createStaffTenant).toHaveBeenCalledTimes(1))
    expect(api.createStaffTenant.mock.calls[0][0]).toMatchObject({
      createSandbox: false,
      licenseType: 3,
      name: 'Globex',
      ownerEmail: 'boss@example.com',
      password: 'longenough1',
    })
    await waitFor(() =>
      expect(api.listStaffTenants.mock.calls.length).toBeGreaterThan(1),
    )
  })
})
