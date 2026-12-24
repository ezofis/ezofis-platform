import type { Edge, Node } from '@xyflow/react'

/**
 * Ask AI is UI only for now: answers are built from the canvas and nothing is
 * sent anywhere. Turn this off to hide the ask bar, the header button and the
 * per-step AI box.
 */
export const ASK_AI_ENABLED = false

export type AskKind = 'explain' | 'fix' | 'plan'

/**
 * Steps in the order a request meets them: from steps nothing points to,
 * following the lines breadth first. Steps no line reaches come last, in
 * canvas order.
 */
export function orderSteps<N extends Pick<Node, 'id'>>(
  nodes: N[],
  edges: Pick<Edge, 'source' | 'target'>[],
): N[] {
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const targets = new Set(edges.map((e) => e.target))
  const queue = nodes.filter((n) => !targets.has(n.id)).map((n) => n.id)
  const seen = new Set<string>()
  const ordered: N[] = []

  while (queue.length) {
    const id = queue.shift() as string
    const node = byId.get(id)
    if (seen.has(id) || !node) continue
    seen.add(id)
    ordered.push(node)
    for (const e of edges) if (e.source === id) queue.push(e.target)
  }
  for (const n of nodes) if (!seen.has(n.id)) ordered.push(n)
  return ordered
}

/** Which sample answer a question gets, from its words. */
export function routeAskQuestion(text: string): AskKind {
  const q = text.toLowerCase()
  if (/\b(fix|missing|improve|wrong|problem|issue|error)/.test(q)) return 'fix'
  if (!q.trim() || /\b(explain|how|what|why|which|describe|summar)/.test(q))
    return 'explain'
  return 'plan'
}
