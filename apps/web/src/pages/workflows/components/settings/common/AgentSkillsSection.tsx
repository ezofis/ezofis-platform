import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import type { AgentTextItem } from '@/api/v6/agentDraft'
import AgentTextList from './AgentTextList'
import SettingsSection from './SettingsSection'

interface Props {
  rules: AgentTextItem[]
  skills: AgentTextItem[]
  /**
   * Why nothing can be shown or edited (no agent chosen, still loading, or the
   * load failed). The lists are hidden then: an empty list would look like
   * "this agent has no skills".
   */
  disabledReason?: string
  /** `disabledReason` is a failed load: shown as an error, not a hint. */
  failed?: boolean
  onRules: (items: AgentTextItem[]) => void
  onSkills: (items: AgentTextItem[]) => void
}

/** "Skill" section: Skills (how-tos) and Rules (must-do / must-not-do). */
export default function AgentSkillsSection({
  disabledReason,
  failed,
  rules,
  skills,
  onRules,
  onSkills,
}: Props) {
  const { t } = useLingui()
  const [isOpen, setIsOpen] = useState(false)
  return (
    <SettingsSection
      icon='lucide:wand-sparkles'
      isOpen={isOpen}
      title={t`Skill`}
      onToggle={() => setIsOpen(!isOpen)}
    >
      <div className='space-y-4' data-testid='agent-skills'>
        {disabledReason ? (
          failed ? (
            <p
              className='rounded-lg bg-red-2 px-3 py-2 text-12 text-red-11'
              data-testid='agent-section-error'
              role='alert'
            >
              {disabledReason}
            </p>
          ) : (
            <p className='text-11 text-gray-9'>{disabledReason}</p>
          )
        ) : (
          <>
            <div className='space-y-2'>
              <div>
                <div className='text-13 font-medium text-gray-12'>{t`Skills`}</div>
                <p className='text-11 text-gray-9'>
                  {t`How-tos the agent can follow. Changes apply to every workflow that uses this agent.`}
                </p>
              </div>
              <AgentTextList items={skills} kind='skill' onChange={onSkills} />
            </div>
            <div className='space-y-2 border-t border-gray-3 pt-3'>
              <div>
                <div className='text-13 font-medium text-gray-12'>{t`Rules`}</div>
                <p className='text-11 text-gray-9'>
                  {t`Short must-do and must-not-do statements.`}
                </p>
              </div>
              <AgentTextList items={rules} kind='rule' onChange={onRules} />
            </div>
          </>
        )}
      </div>
    </SettingsSection>
  )
}
