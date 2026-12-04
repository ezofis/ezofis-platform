import type { Node } from '@xyflow/react'
import type { PanelChrome } from '../panel-shell/types'
import ManualUserSettingsPanel from './ManualUserSettingsPanel'

export default function ManualUserNodeSettings({
  chrome,
  node,
}: {
  chrome?: PanelChrome
  node: Node
}) {
  return <ManualUserSettingsPanel chrome={chrome} node={node} />
}
