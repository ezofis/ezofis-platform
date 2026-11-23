import type { Node } from '@xyflow/react'
import { useEdges, useNodes, useReactFlow } from '@xyflow/react'
import { useCallback, useMemo } from 'react'
import {
  useAgentVersions,
  useAgentVersionSummary,
} from '../../hooks/useAgentBuilder'
import { repointAgentNodes } from '../../utils/agentCopyModel'
import {
  type AgentNodeSettings,
  cleanAgentNode,
  createAgentNode,
  readAgentNode,
} from '../../utils/agentNode'

/**
 * Live Agent-node settings for one canvas node plus an updater. All Agent
 * sections edit `node.data.agentNode` through this one hook.
 */
export default function useAgentNode(node: Node) {
  const { setNodes } = useReactFlow()
  const liveNodes = useNodes()
  const edges = useEdges()
  const current = liveNodes.find((n) => n.id === node.id) || node
  const agent = useMemo(
    () => readAgentNode(current.data) ?? createAgentNode(),
    [current.data],
  )

  const update = useCallback(
    (patch: (prev: AgentNodeSettings) => AgentNodeSettings) =>
      setNodes((nodes) =>
        nodes.map((n) =>
          n.id === node.id
            ? {
                ...n,
                data: {
                  ...n.data,
                  agentNode: cleanAgentNode(
                    patch(readAgentNode(n.data) ?? createAgentNode()),
                  ),
                },
              }
            : n,
        ),
      ),
    [node.id, setNodes],
  )

  /** Every Agent step of the workflow that runs `from` runs `to` instead (the workflow's own copy of an agent, or back to the shared one). */
  const repoint = useCallback(
    (from: string, to: string) =>
      setNodes((nodes) => repointAgentNodes(nodes, from, to)),
    [setNodes],
  )

  const outgoing = useMemo(
    () => edges.filter((e) => e.source === node.id),
    [edges, node.id],
  )

  const versions = useAgentVersions(agent.agentSlug)
  const versionId = useMemo(() => {
    const list = versions.data || []
    if (agent.versionPolicy === 'pinned') {
      return list.find((v) => v.number === agent.pinnedVersion)?.id
    }
    const published = list.filter((v) => v.state === 'published')
    return published.sort((a, b) => b.number - a.number)[0]?.id
  }, [versions.data, agent.versionPolicy, agent.pinnedVersion])
  const summary = useAgentVersionSummary(versionId)

  return {
    agent,
    node: current,
    outgoing,
    repoint,
    summary: summary.data ?? null,
    summaryLoading: summary.isLoading,
    update,
    versionId,
    versions: versions.data || [],
  }
}
