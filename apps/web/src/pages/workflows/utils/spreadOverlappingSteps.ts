/** A step card is 280px wide; this leaves room for the connecting line. */
const MIN_COLUMN = 360
/** Steps closer than this vertically are in the same row. */
const ROW_HEIGHT = 100

type Positioned = { position: { x: number; y: number } }

/**
 * Generated workflows can place step cards on top of each other, hiding the
 * lines between them. Widens every column by the same factor, so the
 * arrangement is kept; a layout with no overlap is returned unchanged.
 */
export const spreadOverlappingSteps = <T extends Positioned>(
  nodes: T[],
): T[] => {
  let closest = MIN_COLUMN
  for (const a of nodes) {
    for (const b of nodes) {
      const dx = b.position.x - a.position.x
      if (dx >= 1 && Math.abs(b.position.y - a.position.y) < ROW_HEIGHT) {
        closest = Math.min(closest, dx)
      }
    }
  }
  // Under 280 the cards overlap; from there on the user's spacing is kept.
  if (closest >= 280) return nodes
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
