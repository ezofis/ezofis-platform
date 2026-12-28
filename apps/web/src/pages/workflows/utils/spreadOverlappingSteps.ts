/** A step card is 280px wide; this leaves room for the connecting line. */
const MIN_COLUMN = 360
/** Steps closer than this vertically are in the same row. */
const ROW_HEIGHT = 100
/**
 * Cards closer than this sideways are on top of each other, not neighbours in
 * the flow: widening the canvas cannot part them without stretching it many
 * times over.
 */
const SAME_COLUMN = 100
const CARD_WIDTH = 280

type Positioned = { position: { x: number; y: number } }

/** Widens every column by the same factor until neighbouring cards are apart. */
const widenColumns = <T extends Positioned>(nodes: T[]): T[] => {
  let closest = MIN_COLUMN
  for (const a of nodes) {
    for (const b of nodes) {
      const dx = b.position.x - a.position.x
      if (
        dx >= SAME_COLUMN &&
        Math.abs(b.position.y - a.position.y) < ROW_HEIGHT
      ) {
        closest = Math.min(closest, dx)
      }
    }
  }
  // From a card's width on, the user's spacing is kept.
  if (closest >= CARD_WIDTH) return nodes
  const origin = Math.min(...nodes.map((n) => n.position.x))
  const factor = MIN_COLUMN / closest
  return nodes.map((n) => ({
    ...n,
    position: {
      ...n.position,
      x: Math.round(origin + (n.position.x - origin) * factor),
    },
  }))
}

/** Moves a card that still lies on another one down to the next free row. */
const stackCovered = <T extends Positioned>(nodes: T[]): T[] => {
  const placed: Positioned['position'][] = []
  const result = [...nodes]
  const topToBottom = nodes
    .map((_, index) => index)
    .sort((a, b) => nodes[a].position.y - nodes[b].position.y)
  let moved = false

  for (const index of topToBottom) {
    const { x } = nodes[index].position
    let { y } = nodes[index].position
    let under = placed.find(
      (p) => Math.abs(p.x - x) < CARD_WIDTH && Math.abs(p.y - y) < ROW_HEIGHT,
    )
    while (under) {
      y = under.y + ROW_HEIGHT
      under = placed.find(
        (p) => Math.abs(p.x - x) < CARD_WIDTH && Math.abs(p.y - y) < ROW_HEIGHT,
      )
    }
    placed.push({ x, y })
    if (y !== nodes[index].position.y) {
      moved = true
      result[index] = { ...nodes[index], position: { x, y } }
    }
  }
  return moved ? result : nodes
}

/**
 * Generated workflows can place step cards on top of each other, hiding the
 * lines between them. Parts them while keeping the arrangement; a layout with
 * no overlap is returned unchanged.
 */
export const spreadOverlappingSteps = <T extends Positioned>(nodes: T[]): T[] =>
  stackCovered(widenColumns(nodes))
