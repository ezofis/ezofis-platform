// @vitest-environment jsdom
import { cleanup, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { DataTableSourceType } from '@/api/v6/dataTables'
import { renderWithProviders } from '@/test-utils/renderWithProviders'

vi.mock('@/components/base/icon/Icon', () => ({ default: () => null }))
vi.mock('@/api/v6/dataTables', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  listDataTableProviders: async () =>
    [
      ['QUICKBOOKS', 'QuickBooks'],
      ['DROPBOX', 'Dropbox'],
      ['SAP_XSUAA', 'SAP BTP XSUAA'],
    ].map(([code, name]) => ({
      available: true,
      code,
      entities: [],
      kind: 'RECORDS',
      name,
    })),
  listSourceConnectors: async () => [],
}))

import SourcePicker from './SourcePicker'
import { emptySource } from './tableHelpers'

const show = (type: DataTableSourceType) =>
  renderWithProviders(
    <SourcePicker
      showErrors={false}
      showSchedule={false}
      source={{ ...emptySource(), type }}
      allowManual
      onChange={() => {}}
    />,
  )
const card = (name: RegExp) => screen.queryByRole('button', { name })

afterEach(cleanup)

it('does not offer SAP or Dropbox for a new table', async () => {
  show('MANUAL')
  expect(await screen.findByRole('button', { name: /QuickBooks/ })).toBeTruthy()
  expect(card(/SAP BTP/)).toBeNull()
  expect(card(/Dropbox/)).toBeNull()
})

it('still shows SAP for a table that already reads from it', async () => {
  show('SAP_XSUAA')
  expect(await screen.findByRole('button', { name: /SAP BTP/ })).toBeTruthy()
  expect(card(/Dropbox/)).toBeNull()
})
