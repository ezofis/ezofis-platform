import type { Node } from '@xyflow/react'
import AgentNodeSettingsPanel from './AgentNodeSettingsPanel'

export default function AgentNodeNodeSettings({ node }: { node: Node }) {
  return <AgentNodeSettingsPanel node={node} />
}
