// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderWithProviders } from '@/test-utils/renderWithProviders'

const get = vi.hoisted(() => vi.fn())
const saveSection = vi.hoisted(() => vi.fn())

// Icons load over the network after a test ends; the repo stubs them in tests.
vi.mock('@/components/base/icon/Icon', () => ({ default: () => null }))
vi.mock('@/api/v6/agentOutputFields', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  fetchOutputFields: get,
}))

vi.mock('@/api/v6/agentDraft', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/api/v6/agentDraft')>()
  return { ...real, agentDraftApi: { ...real.agentDraftApi, saveSection } }
})

import FieldsTable from './FieldsTable'

afterEach(cleanup)

describe('FieldsTable', () => {
  it('shows one row per field, with a lock on a field in use', async () => {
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
    expect(screen.getByTestId('field-in-use').getAttribute('aria-label')).toBe(
      'In use: the headline of a request shows it',
    )
    expect(screen.queryByText('Used by')).toBeNull()
  })

  it('saves a renamed field by itself, saying what it was called', async () => {
    get.mockResolvedValue({
      etag: 'e1',
      fields: [
        {
          description: 'As written.',
          locked: null,
          path: 'rfq.deadline',
          type: 'string',
        },
      ],
    })
    saveSection.mockResolvedValue({ etag: 'e2' })

    renderWithProviders(<FieldsTable slug='toy' />)

    const name = await screen.findByLabelText('Name of rfq.deadline')
    fireEvent.change(name, { target: { value: 'Due date' } })
    fireEvent.blur(name)

    await waitFor(
      () =>
        expect(saveSection).toHaveBeenCalledWith(
          'toy',
          'output',
          {
            fields: [
              {
                description: 'As written.',
                from: 'rfq.deadline',
                path: 'rfq.due_date',
                type: 'string',
              },
            ],
          },
          'e1',
        ),
      { timeout: 3000 },
    )
  })
})
