import { diffArrays } from 'diff'

/**
 * Edit script between two sequences, computed with jsdiff (`diff` package, `diffArrays`).
 * Returns null when more than `maxEdits` edits are needed (the documents are too different to
 * align reliably), so callers can fall back instead of freezing the page.
 */

export type DiffOp = {
  aEnd: number
  aStart: number
  bEnd: number
  bStart: number
  type: 'delete' | 'equal' | 'insert'
}

export const diffSequences = (
  a: ArrayLike<number>,
  b: ArrayLike<number>,
  maxEdits = 4000,
): DiffOp[] | null => {
  const changes = diffArrays(Array.from(a), Array.from(b), {
    maxEditLength: maxEdits,
  })
  if (!changes) return null

  const ops: DiffOp[] = []
  let aPos = 0
  let bPos = 0
  for (const change of changes) {
    const count = change.count ?? change.value.length
    if (!count) continue
    const type: DiffOp['type'] = change.added
      ? 'insert'
      : change.removed
        ? 'delete'
        : 'equal'
    const op: DiffOp = {
      aEnd: aPos + (type === 'insert' ? 0 : count),
      aStart: aPos,
      bEnd: bPos + (type === 'delete' ? 0 : count),
      bStart: bPos,
      type,
    }
    ops.push(op)
    aPos = op.aEnd
    bPos = op.bEnd
  }
  return ops
}

/** Map strings to integers so sequences compare fast. Shared table keeps ids consistent. */
export const createInterner = () => {
  const table = new Map<string, number>()
  return (value: string) => {
    let id = table.get(value)
    if (id === undefined) {
      id = table.size
      table.set(value, id)
    }
    return id
  }
}
