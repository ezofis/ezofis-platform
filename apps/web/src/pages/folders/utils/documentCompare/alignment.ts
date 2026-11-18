import type { AlignmentAnchor, DocPosition, PageInfo } from './types'

/**
 * Scroll syncing by text: a position in one document is mapped to the matching position in the
 * other through the anchors (lines found unchanged in both), interpolating between neighbours.
 * Positions are flattened to "document points": page tops stacked at scale 1.
 */

export const pageOffsets = (pages: PageInfo[]) => {
  const offsets: number[] = []
  let top = 0
  for (const page of pages) {
    offsets.push(top)
    top += page.height
  }
  return offsets
}

const flatten = (offsets: number[], position: DocPosition) =>
  (offsets[position.page - 1] ?? offsets[offsets.length - 1] ?? 0) + position.y

const unflatten = (
  offsets: number[],
  pages: PageInfo[],
  value: number,
): DocPosition => {
  let page = 1
  for (let i = 0; i < offsets.length; i++) {
    if (value >= offsets[i]) page = i + 1
  }
  const height = pages[page - 1]?.height ?? 0
  return {
    page,
    y: Math.max(0, Math.min(height, value - (offsets[page - 1] ?? 0))),
  }
}

export type Aligner = (from: 'a' | 'b', position: DocPosition) => DocPosition

export const createAligner = (
  anchors: AlignmentAnchor[],
  pagesA: PageInfo[],
  pagesB: PageInfo[],
): Aligner => {
  const offA = pageOffsets(pagesA)
  const offB = pageOffsets(pagesB)
  const points = anchors.map((anchor) => ({
    a: flatten(offA, anchor.a),
    b: flatten(offB, anchor.b),
  }))
  const totalA = offA.length
    ? offA[offA.length - 1] + pagesA[pagesA.length - 1].height
    : 0
  const totalB = offB.length
    ? offB[offB.length - 1] + pagesB[pagesB.length - 1].height
    : 0
  // Document start and end always correspond.
  const all = [{ a: 0, b: 0 }, ...points, { a: totalA, b: totalB }]

  return (from, position) => {
    const source = from === 'a' ? 'a' : 'b'
    const target = from === 'a' ? 'b' : 'a'
    const value = flatten(from === 'a' ? offA : offB, position)
    // Anchors are increasing on both sides (a diff keeps order): binary search.
    let low = 0
    let high = all.length - 1
    while (high - low > 1) {
      const mid = (low + high) >> 1
      if (all[mid][source] <= value) low = mid
      else high = mid
    }
    const left = all[low]
    const right = all[high]
    const span = right[source] - left[source]
    const ratio = span > 0 ? (value - left[source]) / span : 0
    const mapped = left[target] + ratio * (right[target] - left[target])
    return target === 'b'
      ? unflatten(offB, pagesB, mapped)
      : unflatten(offA, pagesA, mapped)
  }
}
