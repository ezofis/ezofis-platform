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

  it('moves a card lying on another down instead of stretching the canvas', () => {
    // The Accounts Payable template: the Approver sits 8px beside and 17px
    // below the Rejected end step.
    const result = spreadOverlappingSteps([
      at(50, 50),
      at(479, 70),
      at(1014, 613),
      at(1042, 439),
      at(1553, 590), // Approver
      at(1561, 573), // Rejected
      at(2055, 557),
      at(2131, 785),
    ])
    expect(result.map((n) => n.position.x)).toEqual([
      50, 479, 1014, 1042, 1553, 1561, 2055, 2131,
    ])
    expect(result.map((n) => n.position.y)).toEqual([
      50, 70, 613, 439, 673, 573, 557, 785,
    ])
  })
})
