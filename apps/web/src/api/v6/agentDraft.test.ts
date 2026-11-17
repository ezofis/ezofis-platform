import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import installed from './__fixtures__/installedAgentDraft.json'
import {
  AgentConflictError,
  agentDraftApi,
  AgentValidationError,
  normalizeDiff,
  normalizeDraft,
  normalizeHistory,
  sectionValue,
} from './agentDraft'

const http = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn() }))
vi.mock('@/api/axios', () => ({ axiosV6: http }))
vi.mock('../axios', () => ({ axiosV6: http }))

const contract = (name: string) =>
  JSON.parse(
    readFileSync(
      resolve(
        process.cwd(),
        '../../contracts/agent-builder/fixtures/draft',
        name,
      ),
      'utf8',
    ),
  )

beforeEach(() => vi.resetAllMocks())

describe('normalizeDraft (editor view in the shape the agents service returns)', () => {
  it('reads instructions, skills and rules from `sections`, not from the top level', () => {
    const d = normalizeDraft(installed, 'parts-quote')
    expect(d.instructions).toContain('Never guess a price')
    expect(d.skills).toHaveLength(11)
    expect(d.skills.map((s) => s.mode)).toContain('on_demand')
    expect(d.skills[0].body).toContain('Step one')
    expect(d.rules).toHaveLength(6)
    expect(d.etag).toBe('v5-0123456789abcdef')
    expect(d.headVersion).toBe(5)
    expect(d.liveVersion).toBe(5)
  })

  it('lists rule books and documents once each, and tables with their revisions', () => {
    const d = normalizeDraft(installed, 'parts-quote')
    expect(d.knowledge.map((k) => k.name)).toEqual([
      'overrides',
      'rulebook',
      'inflow',
    ])
    expect(d.knowledge[2].activeRevision).toBeNull()
    expect(d.tables.map((t) => [t.name, t.activeRevision])).toEqual([
      ['price-book', 7],
      ['freight', 3],
      ['recommendations', null],
    ])
  })

  it('reads who uses the agent, and null when that could not be read', () => {
    const d = normalizeDraft(installed, 'x')
    expect(d.usedBy?.count).toBe(2)
    expect(d.usedBy?.items[1]).toMatchObject({
      pinned: true,
      workflowName: 'Order intake (copy)',
    })
    expect(
      normalizeDraft({ ...installed, used_by: null }, 'x').usedBy,
    ).toBeNull()
  })

  it('reads the contract fixture', () => {
    const d = normalizeDraft(contract('draft.get.web.json'), 'toy')
    expect(d.instructions).toBe('You qualify requests.\nBe brief.')
    expect(d.skills.map((s) => s.name)).toEqual(['tone', 'edge-cases'])
    expect(d.rules.map((s) => s.name)).toEqual(['no-guessing'])
    expect(d.usedBy?.count).toBe(2)
  })

  it('round-trips unchanged content to the save payload', () => {
    const d = normalizeDraft(contract('draft.get.web.json'), 'toy')
    const sent = sectionValue('skills', d) as Array<Record<string, unknown>>
    const original = contract('draft.get.web.json').sections.skills as Array<
      Record<string, unknown>
    >
    expect(sent).toEqual(
      original.map(({ chars: _c, tokens_estimate: _t, ...rest }) => rest),
    )
    expect(sectionValue('instructions', d)).toBe(
      'You qualify requests.\nBe brief.',
    )
  })
})

describe('history and diff', () => {
  it('reads history and diff fixtures', () => {
    expect(normalizeHistory(contract('history.get.json'))[0]).toMatchObject({
      live: true,
      number: 2,
    })
    const diff = normalizeDiff(contract('diff.get.json'))
    expect(diff.changed).toBe(true)
    expect(diff.skills.changedItems[0].name).toBe('tone')
    expect(diff.skills.changedItems[0].bodyDiff).toContain(
      '+Be polite and warm.',
    )
  })
})

describe('agentDraftApi', () => {
  it('loads the draft from GET agents/{slug}/draft', async () => {
    http.get.mockResolvedValue({ data: installed })
    const d = await agentDraftApi.getDraft('parts-quote')
    expect(http.get).toHaveBeenCalledWith(
      '/agent-builder/agents/parts-quote/draft',
    )
    expect(d.skills).toHaveLength(11)
  })

  it('saves one section with the ETag in the body', async () => {
    http.put.mockResolvedValue({
      data: contract('section.put.response.published.json'),
    })
    const r = await agentDraftApi.saveSection('toy', 'skills', [], 'v1-x')
    expect(http.put).toHaveBeenCalledWith(
      '/agent-builder/agents/toy/draft/sections/skills',
      { etag: 'v1-x', value: [] },
    )
    expect(r).toMatchObject({ state: 'live', unchanged: false, version: 2 })
  })

  it('reads a draft result that needs the evaluation gate', async () => {
    http.put.mockResolvedValue({
      data: contract('section.put.response.draft.json'),
    })
    expect(
      await agentDraftApi.saveSection('toy', 'instructions', 'x', 'e'),
    ).toMatchObject({
      needs: 'evaluation',
      state: 'draft',
      version: 4,
    })
  })

  it('maps a stale ETag (409) to a conflict', async () => {
    http.put.mockRejectedValue({
      response: { data: contract('error.stale_etag.json').detail, status: 409 },
    })
    await expect(
      agentDraftApi.saveSection('toy', 'skills', [], 'old'),
    ).rejects.toBeInstanceOf(AgentConflictError)
  })

  it('maps a refused save (422 invalid) to readable issues', async () => {
    http.put.mockRejectedValue({
      response: { data: contract('error.invalid.json').detail, status: 422 },
    })
    const err = await agentDraftApi
      .saveSection('toy', 'skills', [], 'e')
      .catch((e) => e)
    expect(err).toBeInstanceOf(AgentValidationError)
    expect((err as AgentValidationError).issues[0].message).toContain(
      'a skill name is 1 to 64',
    )
  })

  it('posts rollback with the version, ETag and discard flag', async () => {
    http.post.mockResolvedValue({ data: contract('rollback.response.json') })
    const r = await agentDraftApi.rollback('toy', 1, 'e', true)
    expect(http.post).toHaveBeenCalledWith(
      '/agent-builder/agents/toy/draft/rollback',
      {
        discard_pending_draft: true,
        etag: 'e',
        version: 1,
      },
    )
    expect(r.version).toBe(3)
  })
})
