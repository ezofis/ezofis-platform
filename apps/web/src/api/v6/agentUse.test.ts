import { describe, expect, it, vi } from 'vitest'
import { loadContractFixture } from '@/test-utils/contractFixtures'

vi.mock('../axios', () => ({ axiosV6: {} }))

import {
  normalizeAttach,
  normalizeNewWorkflow,
  normalizeWhereUsed,
  toUseError,
} from './agentUse'

const fx = (name: string) => loadContractFixture(`use/${name}`)
const httpError = (status: number, data: unknown) => ({
  response: { data, status },
})

describe('agentUse normalizers (contract fixtures)', () => {
  it('reads the new-workflow answer', () => {
    const r = normalizeNewWorkflow(fx('new-workflow.response.json'))
    expect(r.workflowName).toBe('Purchase request triage')
    expect(r.formName).toBe('Purchase request triage form')
    expect(r.steps.map((s) => s.name)).toEqual([
      'Start',
      'Purchase triage',
      'Review',
      'End',
    ])
    expect(r.inputs[0]).toEqual({
      label: 'Supplier',
      name: 'supplier',
      target: 'form.in_supplier',
    })
    expect(r.outputs[1]).toEqual({
      label: 'Reason',
      name: 'reason',
      target: 'out_reason',
    })
    expect(r.notes).toHaveLength(2)
    expect(r.published).toBe(false)
  })

  it('reads the attach answer with unmapped inputs', () => {
    const r = normalizeAttach(fx('attach.response.json'))
    expect(r.stepName).toBe('Purchase triage')
    expect(r.workflowName).toBe('Purchase requests')
    expect(r.live).toBe(false)
    expect(r.unmapped).toEqual([expect.objectContaining({ input: 'amount' })])
  })

  it('reads where-used rows with scope and version policy', () => {
    const r = normalizeWhereUsed(fx('where-used.response.json'))
    expect(r.count).toBe(2)
    expect(r.truncated).toBe(false)
    expect(r.steps[0]).toMatchObject({
      scope: 'shared',
      versionPolicy: 'latest',
      workflowLive: true,
    })
    expect(r.steps[1]).toMatchObject({
      copySlug: 'purchase-triage--8e3f4051',
      pinnedVersion: 2,
      scope: 'own_copy',
      versionPolicy: 'pinned',
    })
  })

  it('is safe on an empty answer', () => {
    expect(normalizeWhereUsed(null)).toEqual({
      count: 0,
      steps: [],
      truncated: false,
    })
  })
})

describe('toUseError', () => {
  it('keeps the rule choices of a step with several ways out', () => {
    const e = toUseError(httpError(422, fx('attach.error.choose_rule.json')))
    expect(e.code).toBe('invalid')
    expect(e.issues[0].path).toBe('ruleId')
    expect(e.rules).toEqual([
      { action: 'Approve', id: 'r_approve', toStepName: 'Finance' },
      { action: 'Reject', id: 'r_reject', toStepName: 'End' },
    ])
  })

  it('knows the live-workflow, not-published and workflow-right errors', () => {
    expect(toUseError(httpError(409, fx('attach.error.live.json'))).code).toBe(
      'workflow_is_live',
    )
    const np = toUseError(httpError(409, fx('error.not_published.json')))
    expect(np.code).toBe('agent_not_published')
    expect(np.detail).toMatch(/Publish it first/)
    expect(
      toUseError(httpError(403, fx('error.workflow_forbidden.json'))).code,
    ).toBe('workflow_forbidden')
  })

  it('falls back on the status', () => {
    expect(toUseError(httpError(403, {})).code).toBe('forbidden')
    expect(toUseError(new Error('network')).code).toBe('unknown')
  })
})
