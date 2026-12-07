import AgentKnowledgeEditor from '@/pages/workflows/components/settings/common/AgentKnowledgeEditor'
import AgentSkillsSection from '@/pages/workflows/components/settings/common/AgentSkillsSection'
import { SectionsFlat } from '@/pages/workflows/components/settings/common/SettingsSection'
import type { AgentTabProps } from '../tabs'
import { useEditState } from './editState'

/**
 * Skills and rules (saved with the shared draft), then documents and rule books. The two sections (Skill, Knowledge) keep their own
 * headers, so the tab turns the flat mode of the other tabs off.
 */
export default function SkillsTab({ slug }: AgentTabProps) {
  const { disabledReason, editor, failed, status } = useEditState()
  return (
    <SectionsFlat.Provider value={false}>
      <div className='flex flex-col gap-1'>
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
    </SectionsFlat.Provider>
  )
}
