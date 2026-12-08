// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderWithProviders } from '@/test-utils/renderWithProviders'
import TryFields from './TryFields'

vi.mock('@/components/base/icon/Icon', () => ({ default: () => null }))
vi.mock('@iconify/react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@iconify/react')>()),
  Icon: () => null,
}))

const NAMES = ['email', 'vendor', 'po', 'amount', 'currency', 'notes']

function Harness({
  docked = true,
  names = NAMES,
}: {
  docked?: boolean
  names?: string[]
}) {
  const [values, setValues] = useState<Record<string, string>>({})
  return (
    <TryFields
      disabled={false}
      docked={docked}
      names={names}
      values={values}
      onChange={(n, v) => setValues((p) => ({ ...p, [n]: v }))}
    />
  )
}

afterEach(cleanup)

describe('TryFields', () => {
  it('lists every field, in the side panel and in the full tab', () => {
    renderWithProviders(<Harness />)
    expect(screen.getAllByRole('textbox')).toHaveLength(NAMES.length)
    cleanup()
    renderWithProviders(<Harness docked={false} />)
    expect(screen.getAllByRole('textbox')).toHaveLength(NAMES.length)
    expect(screen.queryByTestId('try-fields-count')).toBeNull()
  })

  it('counts the filled fields in the side panel', () => {
    renderWithProviders(<Harness />)
    expect(screen.getByTestId('try-fields-count').textContent).toContain(
      '0 of 6',
    )
    fireEvent.change(screen.getAllByRole('textbox')[0], {
      target: { value: 'a@example.com' },
    })
    expect(screen.getByTestId('try-fields-count').textContent).toContain(
      '1 of 6',
    )
  })

  it('shows nothing when the agent has no fields', () => {
    renderWithProviders(<Harness names={[]} />)
    expect(screen.queryAllByRole('textbox')).toHaveLength(0)
    expect(screen.queryByTestId('try-fields-count')).toBeNull()
  })
})
