import { describe, expect, it } from 'vitest'
import {
  normalizeImportCheck,
  normalizeOverviewItem,
} from '@/api/v6/agentLifecycle'
import {
  overviewFixture,
  templatesFixture,
} from '../test-support/agentLifecycleFixtures'
import {
  agentDisplayStatus,
  columnsWithData,
  displayStatusColor,
  filterAgents,
  formatReviewRate,
  sortAgents,
} from './agentListModel'

const items = overviewFixture.agents.map(normalizeOverviewItem)

describe('normalizeOverviewItem', () => {
  it('reads snake_case and marks live agents with waiting changes', () => {
    const triage = items.find((a) => a.slug === 'purchase-triage')!
    expect(triage.status).toBe('live_changes_waiting')
    expect(triage.needsAttention).toBe(true)
    expect(triage.latestVersion).toBe(1)
  })
  it('keeps "no runs" as null and defaults unknown status to draft', () => {
    expect(
      items.find((a) => a.slug === 'supplier-check')!.reviewRate,
    ).toBeNull()
    expect(normalizeOverviewItem({ slug: 'x', status: '???' }).status).toBe(
      'draft',
    )
  })
  it('reads camelCase too, and turns the server share into percent', () => {
    expect(
      normalizeOverviewItem({ reviewRate: 0.03, slug: 'x', status: 'live' })
        .reviewRate,
    ).toBeCloseTo(3)
  })
})

describe('filterAgents', () => {
  it('hides archived unless the Status filter asks for them', () => {
    expect(filterAgents(items, {}, '').map((a) => a.slug)).not.toContain(
      'old-invoice',
    )
    expect(
      filterAgents(items, { status: 'archived' }, '').map((a) => a.slug),
    ).toEqual(['old-invoice'])
  })
  it('Draft keeps only drafts', () => {
    expect(
      filterAgents(items, { status: 'draft' }, '').map((a) => a.slug),
    ).toEqual(['supplier-check'])
  })
  it('Needs attention uses the server flag only', () => {
    expect(
      filterAgents(items, { status: 'attention' }, '').map((a) => a.slug),
    ).toEqual(['purchase-triage'])
  })
  it('searches name and purpose', () => {
    expect(filterAgents(items, {}, 'FREIGHT').map((a) => a.slug)).toEqual([
      'quote-estimator',
    ])
  })
})

describe('display status and sorting', () => {
  it('shows one status per agent', () => {
    const triage = items.find((a) => a.slug === 'purchase-triage')!
    expect(agentDisplayStatus(triage)).toBe('attention')
    expect(agentDisplayStatus({ ...triage, needsAttention: false })).toBe(
      'unpublished',
    )
  })
  it('sorts by name and puts empty values last', () => {
    const byName = sortAgents(items, [{ desc: false, id: 'name' }])
    expect(byName.map((a) => a.name)).toEqual(
      [...items.map((a) => a.name)].sort((a, b) =>
        a.toLowerCase() < b.toLowerCase() ? -1 : 1,
      ),
    )
    const byRate = sortAgents(items, [{ desc: false, id: 'reviewRate' }])
    expect(byRate.at(-1)!.reviewRate ?? null).toBeNull()
  })
  it('leaves out columns nobody has a value for', () => {
    expect(
      columnsWithData([{ ...items[0]!, reviewRate: null }]).reviewRate,
    ).toBe(false)
    expect(columnsWithData(items).description).toBe(true)
  })
})

describe('formatting', () => {
  it('rounds review rate and handles no runs', () => {
    expect(formatReviewRate(6.4)).toBe('6%')
    expect(formatReviewRate(null)).toBeNull()
  })
  it('colours statuses', () => {
    expect(displayStatusColor.live).toBe('green')
    expect(displayStatusColor.draft).toBe('orange')
    expect(displayStatusColor.attention).toBe('red')
  })
})

describe('import check and templates fixtures', () => {
  it('normalises warnings given as strings or objects', () => {
    const r = normalizeImportCheck({
      ok: true,
      summary: 'Found 1 skill',
      warnings: [{ message: 'w1' }, 'w2'],
    })
    expect(r.warnings).toEqual(['w1', 'w2'])
    expect(r.errors).toEqual([])
  })
  it('has a coming-soon template in the fixture', () => {
    expect(templatesFixture.templates.some((t) => t.coming_soon)).toBe(true)
  })
})
