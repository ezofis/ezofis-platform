import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import type { AgentTextItem } from '@/api/v6/agentDraft'
import AgentTextList from './AgentTextList'
import SettingsSection from './SettingsSection'

interface Props {
  rules: AgentTextItem[]
  skills: AgentTextItem[]
  disabledReason?: string
  onRules: (items: AgentTextItem[]) => void
  onSkills: (items: AgentTextItem[]) => void
}

/** "Skill" section: Skills (how-tos) and Rules (must-do / must-not-do). */
export default function AgentSkillsSection({
  disabledReason,
  rules,
  skills,
  onRules,
  onSkills,
}: Props) {
  const { t } = useLingui()
  const [isOpen, setIsOpen] = useState(false)
  const disabled = Boolean(disabledReason)
  return (
    <SettingsSection
      icon='lucide:wand-sparkles'
      isOpen={isOpen}
      title={t`Skill`}
      onToggle={() => setIsOpen(!isOpen)}
    >
      <div className='space-y-4' data-testid='agent-skills'>
        {disabledReason ? (
          <p className='text-11 text-gray-9'>{disabledReason}</p>
        ) : null}
        <div className='space-y-2'>
          <div>
            <div className='text-13 font-medium text-gray-12'>{t`Skills`}</div>
            <p className='text-11 text-gray-9'>
              {t`How-tos the agent can follow. Changes apply to every workflow that uses this agent.`}
            </p>
          </div>
          <AgentTextList
            disabled={disabled}
            items={skills}
            kind='skill'
            onChange={onSkills}
          />
        </div>
        <div className='space-y-2 border-t border-gray-3 pt-3'>
          <div>
            <div className='text-13 font-medium text-gray-12'>{t`Rules`}</div>
            <p className='text-11 text-gray-9'>
              {t`Short must-do and must-not-do statements.`}
            </p>
          </div>
          <AgentTextList
            disabled={disabled}
            items={rules}
            kind='rule'
            onChange={onRules}
          />
        </div>
      </div>
    </SettingsSection>
  )
}
