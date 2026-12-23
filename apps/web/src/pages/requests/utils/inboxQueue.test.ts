import { describe, expect, it } from 'vitest'
import { inboxQueue, queueNeighbours } from './inboxQueue'

const groups = [
  {
    rows: [
      { workflowInstanceId: 'a-old' },
      { today: true, workflowInstanceId: 'a-new' },
    ],
    workflowId: 'a',
  },
  { rows: [{ processId: 'b-old' }], workflowId: 'b' },
]
const queue = inboxQueue(groups, (row) => Boolean(row.today))

describe('My Inbox previous and next', () => {
  it('follows the order on screen, across workflows', () => {
    expect(queue.map((entry) => entry.instanceId)).toEqual([
      'a-new',
      'a-old',
      'b-old',
    ])
    expect(queueNeighbours(queue, 'a-old')).toEqual({
      next: { instanceId: 'b-old', workflowId: 'b' },
      prev: { instanceId: 'a-new', workflowId: 'a' },
    })
  })

  it('has nothing past either end, or for a request that is not listed', () => {
    expect(queueNeighbours(queue, 'a-new').prev).toBeUndefined()
    expect(queueNeighbours(queue, 'b-old').next).toBeUndefined()
    expect(queueNeighbours(queue, 'x')).toEqual({
      next: undefined,
      prev: undefined,
    })
  })
})
