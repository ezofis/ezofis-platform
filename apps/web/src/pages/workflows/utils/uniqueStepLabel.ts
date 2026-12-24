import type { Node } from '@xyflow/react'

/** "Manual User", then "Manual User 2", so steps can be told apart. */
export function uniqueStepLabel(
  label: string,
  nodes: Node[],
  ignoreId?: null | string,
) {
  const taken = new Set(
    nodes.filter((n) => n.id !== ignoreId).map((n) => n.data?.label),
  )
  if (!taken.has(label)) return label

  let next = 2
  while (taken.has(`${label} ${next}`)) next += 1
  return `${label} ${next}`
}
