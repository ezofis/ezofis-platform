import { describe, expect, it } from 'vitest'
import { spreadOverlappingSteps } from './spreadOverlappingSteps'

const at = (x: number, y = 0) => ({ position: { x, y } })

describe('spreadOverlappingSteps', () => {
  it('widens columns that overlap, keeping the arrangement', () => {
    const result = spreadOverlappingSteps([
      at(100),
      at(340),
      at(580),
      at(340, 180),
    ])
    expect(result.map((n) => n.position.x)).toEqual([100, 460, 820, 460])
    expect(result[3].position.y).toBe(180)
  })

  it('leaves a layout without overlap alone', () => {
    const nodes = [at(80), at(480), at(80, 250)]
    expect(spreadOverlappingSteps(nodes)).toBe(nodes)
  })
})
