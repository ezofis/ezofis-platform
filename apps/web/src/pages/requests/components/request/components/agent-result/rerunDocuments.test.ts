import { describe, expect, it } from 'vitest'
import { docKey, newSinceLastRun, type RerunDoc } from './rerunDocuments'

const doc = (id: string, createdAt?: string, name?: string): RerunDoc => ({
  createdAt,
  id,
  name,
})

describe('newSinceLastRun', () => {
  const lastRun = '2026-11-20T10:00:00Z'

  it('returns documents created after the last run', () => {
    const docs = [
      doc('a', '2026-11-20T09:00:00Z'), // before
      doc('b', '2026-11-20T11:00:00Z'), // after
      doc('c', '2026-11-20T12:30:00Z'), // after
    ]
    expect(newSinceLastRun(docs, lastRun).map((d) => d.id)).toEqual(['b', 'c'])
  })

  it('ignores documents at or before the last run, or with no/invalid date', () => {
    const docs = [
      doc('same', lastRun),
      doc('nodate', undefined),
      doc('bad', 'not-a-date'),
    ]
    expect(newSinceLastRun(docs, lastRun)).toEqual([])
  })

  it('returns [] when there are no documents or no last run', () => {
    expect(newSinceLastRun([], lastRun)).toEqual([])
    expect(newSinceLastRun(undefined, lastRun)).toEqual([])
    expect(
      newSinceLastRun([doc('a', '2026-11-21T00:00:00Z')], undefined),
    ).toEqual([])
    expect(
      newSinceLastRun([doc('a', '2026-11-21T00:00:00Z')], 'not-a-date'),
    ).toEqual([])
  })
})

describe('docKey', () => {
  it('prefers id, then name, then the index', () => {
    expect(docKey({ id: 7 }, 3)).toBe('7')
    expect(docKey({ name: 'survey.pdf' }, 3)).toBe('survey.pdf')
    expect(docKey({}, 3)).toBe('3')
  })
})
