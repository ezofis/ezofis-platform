import { describe, expect, it } from 'vitest'
import {
  createdAgentFrom,
  lifecycleErrorText,
  normalizeOverviewItem,
  normalizeTemplate,
  suggestedSlugOf,
} from '@/api/v6/agentLifecycle'

// Shapes copied from contracts/agent-builder/fixtures/lifecycle (the server answers).
const template = {
  accepts: ['text'],
  category: 'Purchasing',
  gives_back: ['The decision', 'Reasons'],
  id: 'purchase-triage',
  summary: 'Approves small purchases and routes the rest.',
  title: 'Purchase request triage',
}
const install = {
  agent: { slug: 'purchase-triage', status: 'draft' },
  etag: 'v1-00',
  template: {
    id: 'purchase-triage',
    samples: { tables: ['purchase-limits'], test_cases: 12 },
  },
  version: { id: 'v', number: 1, state: 'draft' },
}
const conflict = (data: unknown) => ({ response: { data } })

describe('agents lifecycle client against the contract', () => {
  it('reads the gallery fields the server sends', () => {
    expect(normalizeTemplate(template)).toMatchObject({
      accepts: ['text'],
      description: 'Approves small purchases and routes the rest.',
      givesBack: ['The decision', 'Reasons'],
      id: 'purchase-triage',
      name: 'Purchase request triage',
      tag: 'Purchasing',
    })
  })

  it('reads the slug and the samples of create, import and install answers', () => {
    expect(createdAgentFrom(install)).toEqual({
      samples: { tables: ['purchase-limits'], testCases: 12 },
      slug: 'purchase-triage',
    })
    expect(createdAgentFrom({ agent: { slug: 'expense-check' } })).toEqual({
      slug: 'expense-check',
    })
  })

  it('shows the draft version and the review rate as percent', () => {
    const row = normalizeOverviewItem({
      current_version: 3,
      draft_version: 4,
      review_rate: 0.35,
      slug: 'm',
      status: 'live_changes_waiting',
    })
    expect(row.latestVersion).toBe(4)
    expect(row.reviewRate).toBeCloseTo(35)
  })

  it('turns a taken name into a sentence and a free name, never a code', () => {
    const e = conflict({
      detail: 'An agent with this name already exists.',
      error: 'slug_exists',
      suggested_slug: 'purchase-triage-2',
    })
    expect(suggestedSlugOf(e)).toBe('purchase-triage-2')
    expect(lifecycleErrorText(e, 'fallback')).toBe(
      'An agent with this name already exists.',
    )
    expect(
      lifecycleErrorText(conflict({ error: 'agents_unavailable' }), 'fb'),
    ).toBe('fb')
    expect(suggestedSlugOf(conflict({ error: 'invalid' }))).toBeNull()
  })
})
