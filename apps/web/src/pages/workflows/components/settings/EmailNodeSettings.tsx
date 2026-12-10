import type { Node } from '@xyflow/react'
import type { PanelChrome } from '../panel-shell/types'
import EmailSettingsPanel from './EmailSettingsPanel'

export default function EmailNodeSettings({
  chrome,
  node,
}: {
  chrome?: PanelChrome
  node: Node
}) {
  return <EmailSettingsPanel chrome={chrome} node={node} />
}
