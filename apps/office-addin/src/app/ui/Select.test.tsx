import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'

import { DatePicker } from './DatePicker'
import { Select } from './Select'
import { Sheet } from './Sheet'

function TestSelect({ initial = '', creatable = false, onClose = () => {} }: { initial?: string; creatable?: boolean; onClose?: () => void }) {
  const [value, setValue] = useState(initial)
  return (
    <Sheet title="Test" onClose={onClose}>
      <label htmlFor="s">Document type</label>
      <Select id="s" value={value} options={['Contract', 'Credit note', 'Invoice']} onChange={setValue} creatable={creatable} />
      <output>{value}</output>
    </Sheet>
  )
}

function TestDate({ initial = '' }: { initial?: string }) {
  const [value, setValue] = useState(initial)
  return (
    <>
      <label htmlFor="d">Received date</label>
      <DatePicker id="d" value={value} onChange={setValue} />
      <output>{value}</output>
    </>
  )
}

describe('Select', () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn() // not in jsdom
  })
  afterEach(cleanup)

  it('opens a list with radio rows and chooses one', () => {
    render(<TestSelect />)
    const field = screen.getByLabelText('Document type')
    expect(field.textContent).toBe('Select…')
    fireEvent.click(field)
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Contract', 'Credit note', 'Invoice'])
    fireEvent.click(screen.getByRole('option', { name: 'Invoice' }))
    expect(screen.getByRole('status').textContent).toBe('Invoice')
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('searches, says when nothing matches, and can take a typed value', () => {
    render(<TestSelect creatable />)
    fireEvent.click(screen.getByLabelText('Document type'))
    fireEvent.change(screen.getByLabelText('Search'), { target: { value: 'cre' } })
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Credit note', 'Use “cre”'])
    fireEvent.change(screen.getByLabelText('Search'), { target: { value: 'Delivery note' } })
    fireEvent.click(screen.getByRole('option', { name: 'Use “Delivery note”' }))
    expect(screen.getByRole('status').textContent).toBe('Delivery note')
  })

  it('shows "No data found" when the search matches nothing and nothing can be typed in', () => {
    render(
      <Select id="x" value="" options={['A', 'B', 'C', 'D', 'E', 'F', 'G']} onChange={() => {}} />,
    )
    fireEvent.click(screen.getByRole('combobox'))
    fireEvent.change(screen.getByLabelText('Search'), { target: { value: 'zzz' } })
    expect(screen.getByText('No data found')).toBeTruthy()
  })

  it('keeps a value that is not in the list (read by EZOFIS AI) and marks it chosen', () => {
    render(<TestSelect initial="Purchase order" />)
    fireEvent.click(screen.getByLabelText('Document type'))
    expect(screen.getByRole('option', { name: 'Purchase order' }).getAttribute('aria-selected')).toBe('true')
  })

  it('works with the keyboard, and Escape closes the list but not the sheet', () => {
    const onClose = vi.fn()
    render(<TestSelect onClose={onClose} />)
    const field = screen.getByLabelText('Document type')
    fireEvent.keyDown(field, { key: 'ArrowDown' })
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'ArrowDown' })
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Enter' })
    expect(screen.getByRole('status').textContent).toBe('Credit note')
    fireEvent.click(field)
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Escape' })
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(onClose).not.toHaveBeenCalled()
  })
})

describe('DatePicker', () => {
  afterEach(cleanup)

  it('shows the date as DD-MM-YYYY and keeps an ISO value', () => {
    render(<TestDate initial="2026-12-02" />)
    expect((screen.getByLabelText('Received date') as HTMLInputElement).value).toBe('02-12-2026')
  })

  it('takes a typed date, and goes back to the last good one when the text is not a date', () => {
    render(<TestDate initial="2026-12-02" />)
    const input = screen.getByLabelText('Received date') as HTMLInputElement
    fireEvent.change(input, { target: { value: '16/1/2027' } })
    fireEvent.blur(input)
    expect(screen.getByRole('status').textContent).toBe('2027-01-16')
    expect(input.value).toBe('16-01-2027')
    fireEvent.change(input, { target: { value: '31-02-2027' } })
    fireEvent.blur(input)
    expect(input.value).toBe('16-01-2027')
  })

  it('picks a day from the calendar and clears', () => {
    render(<TestDate initial="2026-12-02" />)
    fireEvent.click(screen.getByLabelText('Open calendar'))
    expect(screen.getByText('December 2026')).toBeTruthy()
    fireEvent.click(screen.getByLabelText('Next month'))
    fireEvent.click(screen.getByRole('button', { name: '16-01-2027' }))
    expect(screen.getByRole('status').textContent).toBe('2027-01-16')
    fireEvent.click(screen.getByLabelText('Open calendar'))
    fireEvent.click(screen.getByText('Clear'))
    expect(screen.getByRole('status').textContent).toBe('')
  })
})
