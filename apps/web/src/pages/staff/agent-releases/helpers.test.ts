import { describe, expect, it } from 'vitest'
import type {
  AgentReleaseRun,
  AgentReleaseTenantResult,
} from '@/api/v6/agentReleases'
import {
  clientOptions,
  failedTenantIds,
  idsOf,
  idsText,
  previousVersion,
  releaseErrorCode,
  resultTone,
  startingDescription,
  statusRows,
  tenantLabel,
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

  it('offers clients by name and turns choices into the ids text', () => {
    const words = { live: 'Live', sandbox: 'Sandbox' }
    const options = clientOptions(
      [
        { canReceive: false, id: 's', isSource: true, name: 'EZOFIS' },
        {
          canReceive: true,
          email: 'a@example.com',
          environment: 'live',
          id: 'a',
          isSource: false,
          name: 'Client A',
        },
        {
          canReceive: true,
          environment: 'sandbox',
          id: 'b',
          isSource: false,
          name: null,
        },
        {
          canReceive: false,
          id: 'c',
          isSource: false,
          name: 'No Agent Builder',
        },
      ],
      words,
    )
    expect(options).toEqual([
      { id: 'a', name: 'Client A · a@example.com · Live', value: 'a' },
      { id: 'b', name: 'b · Sandbox', value: 'b' },
    ])
    expect(
      tenantLabel(
        { canReceive: false, id: 'x', isSource: true, name: 'EZOFIS Admin' },
        words,
      ),
    ).toBe('EZOFIS Admin · Live')
    expect(idsText(options)).toBe('a,b')
    expect(idsOf(' a, b ,,')).toEqual(['a', 'b'])
    expect(idsOf('')).toEqual([])
  })

  it('starts the description from the release record, else the AP Invoice default', () => {
    expect(
      startingDescription(
        [{ description: 'Released text', target_slug: 'ap-invoice' }],
        'ap-invoice',
      ),
    ).toBe('Released text')
    expect(startingDescription([], 'ap-invoice')).toMatch(/supplier invoices/)
    expect(startingDescription([], 'other-agent')).toBe('')
  })
})
