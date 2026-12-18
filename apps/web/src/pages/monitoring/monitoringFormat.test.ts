import { describe, expect, it } from 'vitest'
import { endLabelShifts } from './monitoringFormat'

const series = ['ocr', 'ap', 'dash', 'doc'].map((key) => ({
  color: '#000',
  key,
  label: key,
}))

describe('endLabelShifts', () => {
  it('gives no name to lines that end at 0', () => {
    const data = [
      { ap: 0, at: 'a', dash: 0, doc: 0, ocr: 2 },
      { ap: 0, at: 'b', dash: 0, doc: 0, ocr: 0 },
    ]
    expect(endLabelShifts(data, series, 230)).toEqual({})
  })

  it('keeps names on the same value apart', () => {
    const data = [{ ap: 3, at: 'a', dash: 3, doc: 0, ocr: 3 }]
    const shifts = endLabelShifts(data, series, 230)
    expect(Object.keys(shifts)).toEqual(['ocr', 'ap', 'dash'])
    const placed = Object.values(shifts).sort((a, b) => a - b)
    expect(placed[1] - placed[0]).toBeGreaterThanOrEqual(13)
    expect(placed[2] - placed[1]).toBeGreaterThanOrEqual(13)
  })

  it('leaves names that are far apart where they are', () => {
    const data = [{ ap: 2, at: 'a', dash: 0, doc: 0, ocr: 40 }]
    expect(endLabelShifts(data, series, 230)).toEqual({ ap: 0, ocr: 0 })
  })
})
