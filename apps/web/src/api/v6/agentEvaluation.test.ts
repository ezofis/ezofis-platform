import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadContractFixture } from '@/test-utils/contractFixtures'

const http = vi.hoisted(() => ({
  delete: vi.fn(),
  get: vi.fn(),
  patch: vi.fn(),
  post: vi.fn(),
}))
vi.mock('../axios', () => ({ axiosV6: http }))

import {
  agentEvaluationApi,
  EvalError,
  normalizeCase,
  normalizeEstimate,
  normalizeEvaluation,
  normalizeReadinessMeters,
  normalizeWhy,
  toEvalError,
} from './agentEvaluation'

const fixture = (name: string) =>
  loadContractFixture<Record<string, unknown>>(`evaluation/${name}`)

const httpError = (status: number, data: unknown) =>
  Object.assign(new Error('request failed'), { response: { data, status } })

afterEach(() => vi.clearAllMocks())

describe('agentEvaluation normalizers', () => {
  it('reads a completed evaluation', () => {
    const e = normalizeEvaluation(fixture('evaluation.get.completed.json'))
    expect(e.state).toBe('completed')
    expect(e.progress).toEqual({ done: 6, total: 6 })
    expect(e.version).toEqual({
      id: '0f1c2d3e-aaaa-4bbb-8ccc-0123456789ab',
      number: 4,
      state: 'draft',
    })
    expect(e.meters?.correctDecisions).toEqual({
      count: undefined,
      ok: false,
      threshold: 0.9,
      value: 0.8333,
    })
    expect(e.meters?.cases).toEqual({ count: 6, minimum: 5, ok: true })
    expect(e.cases[1]).toEqual({
      caseId: '7a8b9c0d-1111-4222-8333-444455556666',
      important: false,
      name: 'Large desk order',
      result: 'different',
      runs: 1,
      runsRight: 0,
      whyShort: 'Decided approve; expected reject.',
    })
    expect(e.admin).toBeUndefined()
  })

  it('reads a running evaluation without meters', () => {
    const e = normalizeEvaluation(fixture('evaluation.get.running.json'))
    expect(e.state).toBe('running')
    expect(e.meters).toBeNull()
    expect(e.cases).toEqual([])
  })

  it('keeps the admin block only when the server sent it', () => {
    const e = normalizeEvaluation(
      fixture('evaluation.get.completed.admin.json'),
    )
    expect(e.admin).toBeDefined()
  })

  it('reads a case, the estimate, the why and readiness', () => {
    const c = normalizeCase(fixture('case.get.json').case)
    expect(c.expected).toEqual({ decision: 'approve' })
    expect(c.inputs.fields).toEqual({ amount: 450 })
    expect(c.important).toBe(true)

    const est = normalizeEstimate(fixture('estimate.response.user.json'))
    expect(est).toMatchObject({
      cases: 6,
      ready: true,
      runs: 6,
      timeText: 'about a minute',
    })
    expect(est.admin).toBeUndefined()
    expect(
      normalizeEstimate(fixture('estimate.response.admin.json')).admin,
    ).toBeDefined()

    const why = normalizeWhy(fixture('case.why.json'))
    expect(why.suggestion).toEqual({
      tab: 'tables',
      text: 'Check the limit table and the instructions: the amount is above the limit for this department.',
    })
    expect(why.steps).toHaveLength(3)

    const r = normalizeReadinessMeters(fixture('readiness.blocked.json'))
    expect(r.state).toBe('blocked')
    expect(r.canPublish).toBe(false)
    expect(r.meters?.importantCases).toMatchObject({ count: 2, ok: true })
    expect(r.evaluation?.id).toBe('c2f9a6e4-7d41-4e0a-9b52-6d1f7f3b2e10')
  })
})

describe('agentEvaluation errors', () => {
  it('reads the code, the plain sentence and the named cases', () => {
    const e = toEvalError(
      httpError(422, fixture('error.cases_need_files.json')),
    )
    expect(e).toBeInstanceOf(EvalError)
    expect(e.code).toBe('cases_need_files')
    expect(e.cases).toEqual(['Scanned invoice'])
    expect(e.detail).toMatch(/sample files/)
  })

  it('reads a nested detail and falls back on the status', () => {
    expect(
      toEvalError(
        httpError(409, {
          detail: { detail: 'x', error: 'evaluation_running' },
        }),
      ).code,
    ).toBe('evaluation_running')
    expect(toEvalError(httpError(403, {})).code).toBe('forbidden')
    expect(toEvalError(httpError(500, {})).code).toBe('unknown')
  })
})

describe('agentEvaluation calls', () => {
  it('uses the contract routes', async () => {
    http.get.mockResolvedValue({
      data: { test_sets: [{ case_count: 2, id: 's1', name: 'A' }] },
    })
    expect(await agentEvaluationApi.listSets('p t')).toEqual([
      { caseCount: 2, description: '', id: 's1', name: 'A' },
    ])
    expect(http.get).toHaveBeenLastCalledWith(
      '/agent-builder/agents/p%20t/test-sets',
    )

    http.post.mockResolvedValue({
      data: fixture('evaluation.start.response.json'),
    })
    const started = await agentEvaluationApi.start('triage', {
      versionId: 'v1',
    })
    expect(started.state).toBe('running')
    expect(http.post).toHaveBeenLastCalledWith(
      '/agent-builder/agents/triage/evaluations',
      {
        repeats: undefined,
        version_id: 'v1',
        sets: undefined,
      },
    )

    http.post.mockResolvedValue({ data: { case: { id: 'c1', name: 'n' } } })
    await agentEvaluationApi.addCase('s1', {
      expected: { decision: 'approve' },
      important: true,
      inputs: { message: 'hi' },
      name: 'n',
    })
    expect(http.post).toHaveBeenLastCalledWith(
      '/agent-builder/test-sets/s1/cases',
      {
        expected: { decision: 'approve' },
        important: true,
        inputs: { message: 'hi' },
        name: 'n',
      },
    )

    http.patch.mockResolvedValue({ data: { case: { id: 'c1', name: 'm' } } })
    await agentEvaluationApi.updateCase('c1', { name: 'm' })
    expect(http.patch).toHaveBeenLastCalledWith(
      '/agent-builder/test-cases/c1',
      { name: 'm' },
    )

    http.delete.mockResolvedValue({ data: { deleted: true } })
    await agentEvaluationApi.deleteCase('c1')
    expect(http.delete).toHaveBeenLastCalledWith('/agent-builder/test-cases/c1')

    http.get.mockResolvedValue({ data: fixture('case.why.json') })
    await agentEvaluationApi.why('triage', 'e1', 'c1')
    expect(http.get).toHaveBeenLastCalledWith(
      '/agent-builder/agents/triage/evaluations/e1/cases/c1',
    )

    http.get.mockResolvedValue({ data: { evaluations: [] } })
    await agentEvaluationApi.list('triage', 1)
    expect(http.get).toHaveBeenLastCalledWith(
      '/agent-builder/agents/triage/evaluations',
      {
        params: { limit: 1 },
      },
    )

    http.post.mockResolvedValue({
      data: fixture('evaluation.get.completed.json'),
    })
    await agentEvaluationApi.cancel('triage', 'e1')
    expect(http.post).toHaveBeenLastCalledWith(
      '/agent-builder/agents/triage/evaluations/e1/cancel',
      {},
    )
  })

  it('turns a refusal into an EvalError', async () => {
    http.delete.mockRejectedValue(
      httpError(409, { detail: 'Kept.', error: 'case_in_use' }),
    )
    await expect(agentEvaluationApi.deleteCase('c1')).rejects.toMatchObject({
      code: 'case_in_use',
      detail: 'Kept.',
    })
  })
})
