import AgentKnowledgeEditor from '@/pages/workflows/components/settings/common/AgentKnowledgeEditor'
import AgentSkillsSection from '@/pages/workflows/components/settings/common/AgentSkillsSection'
import type { AgentTabProps } from '../tabs'
import { useEditState } from './editState'

/** Skills and rules (saved with the shared draft), then documents and rule books. Each is its own card. */
export default function SkillsTab({ slug }: AgentTabProps) {
  const { disabledReason, editor, failed, status } = useEditState()
  return (
    <div className='flex flex-col gap-3'>
      <AgentSkillsSection
        disabledReason={disabledReason}
        failed={failed}
        rules={editor.content?.rules ?? []}
        skills={editor.content?.skills ?? []}
        onRules={(rules) => editor.edit((prev) => ({ ...prev, rules }))}
        onSkills={(skills) => editor.edit((prev) => ({ ...prev, skills }))}
      />
      <AgentKnowledgeEditor
        disabledReason={disabledReason}
        slug={slug}
        status={status}
        onRetry={editor.retry}
      />
    </div>
  )
}
