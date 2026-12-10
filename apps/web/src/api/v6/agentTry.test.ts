import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadContractFixture } from '@/test-utils/contractFixtures'

const http = vi.hoisted(() => ({
  delete: vi.fn(),
  get: vi.fn(),
  post: vi.fn(),
}))
vi.mock('../axios', () => ({ axiosV6: http }))

import { agentTryApi, normalizeTryAnswer, toTryError } from './agentTry'

const fixture = (name: string) =>
  loadContractFixture<Record<string, unknown>>(`evaluation/${name}`)

afterEach(() => vi.clearAllMocks())

const httpError = (status: number, data: unknown) =>
  Object.assign(new Error('request failed'), { response: { data, status } })

describe('agentTry API', () => {
  it('reads the contract answer', () => {
    const a = normalizeTryAnswer(fixture('try.response.json'))
    expect(a.session).toBe('3f6c2a9e-5d84-4c1b-a0f2-7e9d1b4c8a55')
    expect(a.turn).toBe(1)
    expect(a.ran).toEqual({
      label: 'Running your draft (version 4), not live yet.',
      target: 'draft',
      version: {
        id: '0f1c2d3e-aaaa-4bbb-8ccc-0123456789ab',
        number: 4,
        state: 'draft',
      },
    })
    expect(a.status).toBe('done')
    expect(a.output).toEqual({
      decision: 'approve',
      summary: 'Within the limit.',
    })
    expect(a.checks).toEqual([
      {
        ok: true,
        severity: 'error',
        text: 'The amount is at most the limit for this department.',
      },
    ])
    expect(a.steps).toHaveLength(2)
    expect(a.followUpAllowed).toBe(true)
    expect(a.expiresInMinutes).toBe(30)
    expect(a.admin).toEqual({
      model: 'tenant default',
      ms: 4200,
      runId: '7b1d0c52-0000-4000-8000-000000000001',
      tokensIn: 1800,
      tokensOut: 120,
    })
  })

  it('reads the version and the limits the run used when the server sends them', () => {
    const raw = fixture('try.response.json')
    const t = raw.try as Record<string, unknown>
    const admin = {
      ...(t.admin as Record<string, unknown>),
      limits: { token_budget: 450000, max_tool_rounds: 40, timeout_s: 120 },
      version: 12,
    }
    const a = normalizeTryAnswer({ try: { ...t, admin } }).admin
    expect(a?.version).toBe(12)
    expect(a?.limits).toBe('reading limit 450,000 · tool rounds 40 · timeout 120 s')
  })

  it('has no admin block when the server removed it', () => {
    const raw = fixture('try.response.json')
    const t = { ...(raw.try as Record<string, unknown>) }
    delete t.admin
    expect(normalizeTryAnswer({ try: t }).admin).toBeUndefined()
  })

  it('sends the start body of the contract', async () => {
    http.post.mockResolvedValue({ data: fixture('try.response.json') })
    const req = fixture('try.request.json') as {
      fields: Record<string, unknown>
      message: string
      target: 'draft'
    }
    await agentTryApi.start(
      'purchase-triage',
      { fields: req.fields, message: req.message },
      req.target,
    )
    expect(http.post).toHaveBeenCalledWith(
      '/agent-builder/agents/purchase-triage/draft/try',
      req,
    )
  })

  it('sends a follow-up turn and file references', async () => {
    http.post.mockResolvedValue({ data: fixture('try.response.json') })
    const req = fixture('try.turn.request.json') as { message: string }
    await agentTryApi.turn('a', 's-1', { message: req.message })
    expect(http.post).toHaveBeenLastCalledWith(
      '/agent-builder/agents/a/draft/try/s-1/turns',
      req,
    )
    await agentTryApi.turn('a', 's-1', {
      files: [{ blobPath: 'tmp/x.pdf', name: 'x.pdf' }],
    })
    expect(http.post).toHaveBeenLastCalledWith(
      '/agent-builder/agents/a/draft/try/s-1/turns',
      { files: [{ blob_path: 'tmp/x.pdf', name: 'x.pdf' }] },
    )
  })

  it('saves a case with the contract body and reads the answer', async () => {
    http.post.mockResolvedValue({
      data: fixture('try.save-case.response.json'),
    })
    const body = fixture('try.save-case.request.json') as {
      expected: Record<string, unknown>
      important: boolean
      name: string
      test_set: string
      turn: number
    }
    const saved = await agentTryApi.saveCase('a', 's-1', {
      expected: body.expected,
      important: body.important,
      name: body.name,
      testSet: body.test_set,
      turn: body.turn,
    })
    expect(http.post).toHaveBeenCalledWith(
      '/agent-builder/agents/a/draft/try/s-1/save-case',
      { ...body, notes: undefined },
    )
    expect(saved.caseName).toBe('Three chairs')
    expect(saved.testSet).toEqual({
      created: true,
      id: '5b7a0c52-0e27-4d6a-9c1e-0d9a4f3f8a11',
      name: 'Saved from Try it',
    })
  })

  it('maps the contract errors', async () => {
    expect(toTryError(httpError(409, { error: 'no_draft' })).code).toBe(
      'no_draft',
    )
    expect(
      toTryError(httpError(404, { detail: { error: 'session_expired' } })).code,
    ).toBe('session_expired')
    expect(toTryError(httpError(429, {})).code).toBe('too_many_tries')
    expect(toTryError(httpError(500, {})).code).toBe('unknown')
    http.post.mockRejectedValue(
      httpError(409, { error: 'no_published_version' }),
    )
    await expect(
      agentTryApi.start('a', { message: 'x' }),
    ).rejects.toMatchObject({ code: 'no_published_version', status: 409 })
  })

  it('ends a session quietly, even when it is already gone', async () => {
    http.delete.mockRejectedValue(httpError(404, { error: 'session_expired' }))
    await expect(agentTryApi.end('a', 's-1')).resolves.toBe(false)
  })

  it('reads what the newest version accepts', async () => {
    http.get.mockImplementation((url: string) =>
      Promise.resolve({
        data: url.endsWith('/versions')
          ? {
              versions: [
                { id: 'v3', number: 3 },
                { id: 'v4', number: 4 },
              ],
            }
          : {
              summary: {
                inputs: {
                  accepts_files: true,
                  fields: ['amount', 'department'],
                },
                output_schema: { type: 'object' },
              },
            },
      }),
    )
    const inputs = await agentTryApi.getInputs('a')
    expect(http.get).toHaveBeenLastCalledWith(
      '/agent-builder/agent-versions/v4/summary',
    )
    expect(inputs).toMatchObject({
      acceptsFiles: true,
      fields: ['amount', 'department'],
      outputSchema: { type: 'object' },
      versionId: 'v4',
    })
  })
})
