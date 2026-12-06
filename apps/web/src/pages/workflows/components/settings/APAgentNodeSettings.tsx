import type { Node } from '@xyflow/react'
import type { PanelChrome } from '../panel-shell/types'
import APAgentSettingsPanel from './APAgentSettingsPanel'

export default function APAgentNodeSettings({
  chrome,
  node,
}: {
  chrome?: PanelChrome
  node: Node
}) {
  return <APAgentSettingsPanel chrome={chrome} node={node} />
}
