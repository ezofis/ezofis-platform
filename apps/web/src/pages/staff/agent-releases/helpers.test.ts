import { describe, expect, it } from 'vitest'
import type {
  AgentReleaseRun,
  AgentReleaseTenantResult,
} from '@/api/v6/agentReleases'
import {
  failedTenantIds,
  previousVersion,
  releaseErrorCode,
  resultTone,
  statusRows,
} from './helpers'

const result = (
  over: Partial<AgentReleaseTenantResult>,
): AgentReleaseTenantResult => ({
  error: null,
  result: null,
  status: 200,
  tenantId: 't1',
  tenantName: 'Client A',
  ...over,
})

describe('agent release helpers', () => {
  it('colours what happened for each client', () => {
    expect(resultTone(result({ result: { action: 'updated' } }))).toBe(
      'success',
    )
    expect(resultTone(result({ result: { action: 'would_create' } }))).toBe(
      'success',
    )
    expect(resultTone(result({ result: { action: 'kept' } }))).toBe('warning')
    expect(resultTone(result({ result: { action: 'draft_saved' } }))).toBe(
      'warning',
    )
    expect(resultTone(result({ result: { action: 'none' } }))).toBe('neutral')
    expect(resultTone(result({ error: 'busy', status: 503 }))).toBe('danger')
  })

  it('lists the failed clients to re-run them', () => {
    const run = {
      results: [
        result({ tenantId: 'a' }),
        result({ error: 'x', tenantId: 'b' }),
        result({ error: 'y', tenantId: 'c' }),
      ],
    } as AgentReleaseRun
    expect(failedTenantIds(run)).toBe('b,c')
    expect(failedTenantIds(null)).toBe('')
  })

  it('turns the status into one row per client and agent', () => {
    const rows = statusRows([
      {
        agents: [
          {
            matches_release: true,
            name: 'AP Invoice',
            published_version: 3,
            release: { source_slug: 'ap-invoice-2', source_version: 2 },
            slug: 'ap-invoice',
            status: 'active',
          },
        ],
        error: null,
        tenantId: 't1',
        tenantName: 'Client A',
      },
      { agents: null, error: 'busy', tenantId: 't2', tenantName: null },
    ])
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({
      publishedVersion: 3,
      releasedVersion: 2,
      slug: 'ap-invoice',
      sourceSlug: 'ap-invoice-2',
      tenantName: 'Client A',
    })
    expect(rows[1]).toMatchObject({ error: 'busy', tenantName: 't2' })
    expect(previousVersion(rows[0])).toBe(1)
    expect(previousVersion({ ...rows[0], releasedVersion: 1 })).toBeNull()
  })

  it('reads the error code of an API answer', () => {
    expect(
      releaseErrorCode({ detail: 'x', error: 'release_source_not_set' }),
    ).toBe('release_source_not_set')
    expect(releaseErrorCode({ detail: 'x' })).toBeNull()
    expect(releaseErrorCode(undefined)).toBeNull()
    expect(releaseErrorCode('busy')).toBeNull()
  })
})
