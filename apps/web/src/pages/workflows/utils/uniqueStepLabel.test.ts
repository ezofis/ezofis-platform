import type { Node } from '@xyflow/react'
import { describe, expect, it } from 'vitest'
import { uniqueStepLabel } from './uniqueStepLabel'

const node = (id: string, label: string): Node => ({
  data: { label },
  id,
  position: { x: 0, y: 0 },
})

describe('uniqueStepLabel', () => {
  it('keeps a free label and numbers a taken one', () => {
    expect(uniqueStepLabel('Manual User', [])).toBe('Manual User')
    expect(
      uniqueStepLabel('Manual User', [
        node('a', 'Manual User'),
        node('b', 'Manual User 2'),
      ]),
    ).toBe('Manual User 3')
  })

  it('ignores the step being changed', () => {
    expect(
      uniqueStepLabel('Manual User', [node('a', 'Manual User')], 'a'),
    ).toBe('Manual User')
  })
})
