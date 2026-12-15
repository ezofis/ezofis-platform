import { startTab, TOUR } from './outlook'

describe('startTab', () => {
  it('opens Save email when an email is selected, else Ask AI; a ?tab= of an older manifest wins', () => {
    expect(startTab('', true)).toBe('save')
    expect(startTab('', false)).toBe('ai')
    expect(startTab('?tab=find', true)).toBe('find')
    // The launcher ("home") and Approvals are gone: an old ?tab= falls back like no tab at all.
    expect(startTab('?tab=home', false)).toBe('ai')
    expect(startTab('?tab=approvals', true)).toBe('save')
  })
})

describe('tour', () => {
  it('starts on Ask AI (there is no home page) and ends with how to pin EZOFIS', () => {
    expect(TOUR[0]!.tab).toBe('ai')
    expect(TOUR.some((s) => (s.tab as string) === 'home')).toBe(false)
    expect(TOUR.at(-1)!.title).toBe('Pin EZOFIS for one-click access')
  })
})
