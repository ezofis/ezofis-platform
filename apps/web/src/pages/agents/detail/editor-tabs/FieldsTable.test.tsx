// @vitest-environment jsdom
import { cleanup, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderWithProviders } from '@/test-utils/renderWithProviders'

const get = vi.hoisted(() => vi.fn())

// Icons load over the network after a test ends; the repo stubs them in tests.
vi.mock('@/components/base/icon/Icon', () => ({ default: () => null }))
vi.mock('@/api/v6/agentOutputFields', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  fetchOutputFields: get,
}))

import FieldsTable from './FieldsTable'

afterEach(cleanup)

describe('FieldsTable', () => {
  it('shows one row per field, with what uses a locked one', async () => {
    get.mockResolvedValue({
      etag: 'e1',
      fields: [
        {
          description: '',
          locked: 'the headline of a request shows it',
          path: 'rfq.project_name',
          type: 'string',
        },
        {
          description: 'As written.',
          locked: null,
          path: 'rfq.deadline',
          type: 'string',
        },
      ],
    })

    renderWithProviders(<FieldsTable slug='toy' />)

    expect(await screen.findByTestId('fields-table')).toBeTruthy()
    expect(screen.getAllByTestId('output-field')).toHaveLength(2)
    expect(
      screen.getByText('the headline of a request shows it'),
    ).toBeTruthy()
  })
})
