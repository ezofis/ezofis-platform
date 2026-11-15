import { describe, expect, it } from 'vitest'
import type { InstanceAgentRun } from '@/api/v6/agentRuns'
import { awaitsNodeRun } from './useAgentRuns'

const run = (activityId: string) => ({ activityId }) as InstanceAgentRun

describe('awaitsNodeRun', () => {
  it('waits for the run of the node the ticket is on even when earlier nodes already have runs', () => {
    expect(awaitsNodeRun([run('prep')], true, 'qualify')).toBe(true)
    expect(awaitsNodeRun([run('prep'), run('qualify')], true, 'qualify')).toBe(
      false,
    )
    expect(awaitsNodeRun(undefined, true, 'qualify')).toBe(true)
  })
  it('without a node id it keeps the old rule: only an empty list is awaited, and only when a run is expected', () => {
    expect(awaitsNodeRun([], true)).toBe(true)
    expect(awaitsNodeRun([run('prep')], true)).toBe(false)
    expect(awaitsNodeRun([], false)).toBe(false)
  })
})
