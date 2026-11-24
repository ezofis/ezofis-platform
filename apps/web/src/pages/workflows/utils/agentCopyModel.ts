import type { Node } from '@xyflow/react'

/** A workflow copy's slug is `<shared slug>--<8 letters or digits of the workflow id>` (optionally `-xxxx`). Only a hint: the API decides. */
const COPY_SLUG = /--[a-z0-9]{8}(?:-[a-z0-9]{4})?$/

export const looksLikeCopySlug = (slug: string) => COPY_SLUG.test(slug)

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The saved workflow's id as the API wants it, or '' while the workflow is not saved yet. */
export const savedWorkflowId = (value: unknown): string => {
  const text = typeof value === 'string' ? value.trim() : ''
  return GUID.test(text) ? text : ''
}

/**
 * Every Agent step of the workflow that runs `from` runs `to` instead (all steps of one agent share the workflow's copy). Other steps and
 * the rest of each node stay as they are; nodes are returned unchanged when nothing matches.
 */
export const repointAgentNodes = (
  nodes: Node[],
  from: string,
  to: string,
): Node[] => {
  if (!from || !to || from === to) return nodes
  let changed = false
  const next = nodes.map((n) => {
    const settings = (n.data as { agentNode?: { agentSlug?: string } })
      ?.agentNode
    if (settings?.agentSlug !== from) return n
    changed = true
    return {
      ...n,
      data: {
        ...n.data,
        agentNode: {
          ...settings,
          agentSlug: to,
          // The version a step pinned belongs to the agent it pinned; the copy has its own numbers.
          pinnedVersion: undefined,
          versionPolicy: 'latest',
        },
      },
    }
  })
  return changed ? next : nodes
}
