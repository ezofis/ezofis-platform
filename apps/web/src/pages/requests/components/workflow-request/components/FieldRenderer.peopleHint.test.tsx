// @vitest-environment jsdom
import { cleanup, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import authUserStore from '@/stores/authUserStore'
import { renderWithProviders } from '@/test-utils/renderWithProviders'
import FieldRenderer from './FieldRenderer'

vi.mock('@/api/v6/user', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getUsers: vi.fn(async () => ({
    data: [{ email: 'me@example.com', id: 'u1' }],
    error: null,
  })),
}))

const field = {
  id: 'f_person',
  label: 'Approver',
  type: 'SINGLE_SELECT',
  settings: {
    general: {},
    specific: { optionsType: 'USER_LIST' },
    validation: {},
  },
}

const renderAs = (role: string) => {
  authUserStore.setState({
    session: { email: 'me@example.com', id: 'u1', role },
  } as never)
  renderWithProviders(
    <FieldRenderer
      field={field}
      repositoryId={undefined}
      value=''
      onChange={() => {}}
    />,
  )
}

afterEach(cleanup)

describe('user list with nobody else to choose', () => {
  it('tells an administrator to invite a teammate', async () => {
    renderAs('Admin')
    expect(await screen.findByText(/so invite a teammate/)).toBeTruthy()
  })

  it('tells everyone else to ask an administrator', async () => {
    renderAs('Business User')
    expect(await screen.findByText(/ask your administrator/)).toBeTruthy()
  })
})
