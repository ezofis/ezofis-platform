import { displayDate, fromIso, monthGrid, parseTyped, toIso } from './dates'

describe('DatePicker dates', () => {
  it('shows dates as DD-MM-YYYY', () => {
    expect(displayDate('2026-12-07')).toBe('07-12-2026')
    expect(displayDate('2026-02-30')).toBe('')
    expect(displayDate('')).toBe('')
  })

  it('reads typed dates day first, or ISO', () => {
    expect(parseTyped('7-12-2026')).toBe('2026-12-07')
    expect(parseTyped('07/12/2026')).toBe('2026-12-07')
    expect(parseTyped('07.12.26')).toBe('2026-12-07')
    expect(parseTyped('2026-12-07')).toBe('2026-12-07')
  })

  it('refuses what is not a real date', () => {
    expect(parseTyped('31-02-2026')).toBeNull()
    expect(parseTyped('12-13-2026')).toBeNull()
    expect(parseTyped('soon')).toBeNull()
    expect(parseTyped('')).toBeNull()
  })

  it('keeps the calendar day in local time', () => {
    expect(toIso(fromIso('2026-01-01')!)).toBe('2026-01-01')
  })

  it('lays out a month as six Sunday-first weeks', () => {
    const grid = monthGrid(2026, 11) // December 2026 starts on a Tuesday
    expect(grid).toHaveLength(42)
    expect(grid[0]).toEqual({ iso: '2026-11-29', day: 29, outside: true })
    expect(grid[2]).toEqual({ iso: '2026-12-01', day: 1, outside: false })
    expect(grid.filter((d) => !d.outside)).toHaveLength(31)
  })
})
