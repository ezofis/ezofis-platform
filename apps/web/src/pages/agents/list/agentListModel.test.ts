import { describe, expect, it } from 'vitest'
import {
  normalizeImportCheck,
  normalizeOverviewItem,
} from '@/api/v6/agentLifecycle'
import {
  overviewFixture,
  templatesFixture,
} from '../test-support/agentLifecycleFixtures'
import { filterAgents, formatReviewRate, statusColor } from './agentListModel'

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
  it('hides archived under All and shows them under Archived', () => {
    expect(filterAgents(items, 'all', '').map((a) => a.slug)).not.toContain(
      'old-invoice',
    )
    expect(filterAgents(items, 'archived', '').map((a) => a.slug)).toEqual([
      'old-invoice',
    ])
  })
  it('Live includes live with waiting changes; Drafts only drafts', () => {
    expect(filterAgents(items, 'live', '')).toHaveLength(2)
    expect(filterAgents(items, 'draft', '').map((a) => a.slug)).toEqual([
      'supplier-check',
    ])
  })
  it('Needs attention uses the server flag only', () => {
    expect(filterAgents(items, 'attention', '').map((a) => a.slug)).toEqual([
      'purchase-triage',
    ])
  })
  it('searches name and purpose', () => {
    expect(filterAgents(items, 'all', 'FREIGHT').map((a) => a.slug)).toEqual([
      'quote-estimator',
    ])
  })
})

describe('formatting', () => {
  it('rounds review rate and handles no runs', () => {
    expect(formatReviewRate(6.4)).toBe('6%')
    expect(formatReviewRate(null)).toBeNull()
  })
  it('colours statuses', () => {
    expect(statusColor('live')).toBe('green')
    expect(statusColor('draft')).toBe('orange')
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
