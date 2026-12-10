import { describe, expect, it } from 'vitest'
import { orderSteps, routeAskQuestion } from './askAi'

describe('routeAskQuestion', () => {
  it('sends questions to the matching sample answer', () => {
    expect(routeAskQuestion('Explain this workflow')).toBe('explain')
    expect(routeAskQuestion('')).toBe('explain')
    expect(routeAskQuestion('What should I fix?')).toBe('fix')
    expect(routeAskQuestion('Add a Slack alert when rejected')).toBe('plan')
  })
})

describe('orderSteps', () => {
  it('follows the lines from the first step', () => {
    const nodes = [{ id: 'end' }, { id: 'b' }, { id: 'a' }, { id: 'loose' }]
    const edges = [
      { source: 'a', target: 'b' },
      { source: 'b', target: 'end' },
    ]
    expect(orderSteps(nodes, edges).map((n) => n.id)).toEqual([
      'a',
      'loose',
      'b',
      'end',
    ])
  })

  it('does not loop on a line back to an earlier step', () => {
    const nodes = [{ id: 'a' }, { id: 'b' }]
    const edges = [
      { source: 'a', target: 'b' },
      { source: 'b', target: 'a' },
    ]
    expect(orderSteps(nodes, edges).map((n) => n.id)).toEqual(['a', 'b'])
  })
})
