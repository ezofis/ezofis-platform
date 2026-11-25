import AgentToolsSection from '@/pages/workflows/components/settings/common/AgentToolsSection'
import type { AgentTabProps } from '../tabs'

/** Built-in and own tools; each change is saved by the tools editor itself. */
export default function ToolsTab({ slug }: AgentTabProps) {
  return <AgentToolsSection slug={slug} />
}
