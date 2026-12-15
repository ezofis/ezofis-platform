// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderWithProviders } from '@/test-utils/renderWithProviders'

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  session: { permissionKeys: [] as unknown[], role: 'User' },
}))

vi.mock('@/components/base/icon/Icon', () => ({ default: () => null }))
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }))
vi.mock('@/components/common/CustomFilter', () => ({
  default: ({ onSearchChange }: { onSearchChange: (v: string) => void }) => (
    <input
      aria-label='search'
      onChange={(e) => onSearchChange(e.target.value)}
    />
  ),
}))
vi.mock('@/api/v6/templates', () => ({
  createFromTemplate: vi.fn(),
  listSystemTemplates: mocks.list,
}))
vi.mock('@/stores/authUserStore', () => ({
  default: (select: (s: unknown) => unknown) =>
    select({ session: mocks.session }),
}))

import ModuleTemplatesView from './ModuleTemplatesView'
import TopbarModuleTabs from './TopbarModuleTabs'

const tpl = (id: string, title: string, category: string) => ({
  category,
  description: `${title} description`,
  icon: 'receipt',
  id,
  module: 'workflows',
  strip: null,
  tags: [],
  title,
})

afterEach(() => {
  cleanup()
  mocks.list.mockReset()
})

const renderView = () =>
  renderWithProviders(
    <>
      <TopbarModuleTabs />
      <ModuleTemplatesView module='workflows'>
        <div>the list</div>
      </ModuleTemplatesView>
    </>,
  )

describe('ModuleTemplatesView', () => {
  it('shows only the list without create permission', () => {
    mocks.session.role = 'User'
    mocks.session.permissionKeys = [{ key: 'workflow', visible: false }]
    renderView()
    expect(screen.getByText('the list')).toBeTruthy()
    expect(screen.queryByRole('tab')).toBeNull()
    expect(mocks.list).not.toHaveBeenCalled()
  })

  it('offers tabs for a tenant admin and filters the gallery', async () => {
    mocks.session.role = 'TenantAdmin'
    mocks.session.permissionKeys = []
    mocks.list.mockResolvedValue([
      tpl('a', 'Accounts Payable', 'Finance'),
      tpl('b', 'Purchase Request', 'Procurement'),
    ])
    renderView()
    await waitFor(() => screen.getByText('Templates (2)'))
    fireEvent.click(screen.getByText('Templates (2)'))
    await waitFor(() => screen.getByText('Accounts Payable'))
    fireEvent.change(screen.getByLabelText('search'), {
      target: { value: 'purchase' },
    })
    expect(screen.queryByText('Accounts Payable')).toBeNull()
    expect(screen.getByText('Purchase Request')).toBeTruthy()
  })
})
