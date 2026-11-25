/**
 * TEST SUPPORT ONLY. Sample answers shaped like design section 4 (slice A0).
 * Replace with the published fixtures in contracts/agent-builder once A0 lands.
 * Names and values are made up.
 */
export const overviewFixture = {
  agents: [
    {
      changes_waiting: false,
      evaluation_state: 'passing',
      last_run_at: '2026-11-23T10:00:00Z',
      latest_version: 3,
      name: 'Quote estimator',
      needs_attention: false,
      owner: 'Alex Example',
      purpose: 'Reads a freight request and drafts a quote.',
      review_rate: 0.064,
      slug: 'quote-estimator',
      status: 'live',
    },
    {
      changes_waiting: true,
      latest_version: 1,
      name: 'Purchase request triage',
      needs_attention: true,
      owner: 'Sam Example',
      purpose: 'Sorts purchase requests by limit and budget.',
      review_rate: 0.22,
      slug: 'purchase-triage',
      status: 'live',
    },
    {
      name: 'Supplier onboarding check',
      owner: 'Alex Example',
      purpose: 'Checks a new supplier form for missing details.',
      review_rate: null,
      slug: 'supplier-check',
      status: 'draft',
    },
    {
      name: 'Old invoice reader',
      purpose: 'Retired.',
      slug: 'old-invoice',
      status: 'archived',
    },
  ],
}

export const templatesFixture = {
  templates: [
    {
      by: 'EZOFIS',
      description: 'Drafts a quote from a freight request.',
      id: 'quote',
      name: 'Freight quote',
      tag: 'Logistics',
    },
    {
      by: 'EZOFIS',
      coming_soon: true,
      description: 'Sorts purchase requests.',
      id: 'purchase-triage',
      name: 'Purchase request triage',
      tag: 'Finance',
    },
  ],
}
