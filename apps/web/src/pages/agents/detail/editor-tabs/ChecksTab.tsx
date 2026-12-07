import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import AgentChecksEditor from '@/pages/workflows/components/settings/common/AgentChecksEditor'
import SettingCard from '@/pages/workflows/components/settings/common/SettingCard'
import { createAgentNode } from '@/pages/workflows/utils/agentNode'
import type { AgentTabProps } from '../tabs'

/**
 * The agent's checks (agent-wide, own Save). The editor also offers a
 * per-step severity switch; outside a workflow step it only changes this
 * screen, so a note says where that setting lives.
 */
export default function ChecksTab({ slug }: AgentTabProps) {
  const { t } = useLingui()
  const [node, setNode] = useState(() => createAgentNode(slug))
  return (
    <SettingCard
      description={t`What a good answer looks like. Guardrails change the agent for every workflow that uses it. Making a warning stricter for one step is set in that workflow step.`}
      icon='lucide:shield-check'
      iconClassName='text-green-10'
      title={t`Guardrails`}
    >
      <AgentChecksEditor
        agent={node}
        nodeSeverity={false}
        slug={slug}
        update={setNode}
      />
    </SettingCard>
  )
}
