import type { Node } from '@xyflow/react'
import type { PanelChrome } from '../panel-shell/types'
import AgentNodeSettingsPanel from './AgentNodeSettingsPanel'

export default function AgentNodeNodeSettings({
  chrome,
  node,
}: {
  chrome?: PanelChrome
  node: Node
}) {
  return <AgentNodeSettingsPanel chrome={chrome} node={node} />
}
