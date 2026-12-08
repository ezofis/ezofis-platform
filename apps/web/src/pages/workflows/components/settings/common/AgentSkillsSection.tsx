import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import type { AgentTextItem } from '@/api/v6/agentDraft'
import AgentTextList from './AgentTextList'
import SettingCard from './SettingCard'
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

const countStatus = (n: number, one: string, many: string, none: string) =>
  n === 0 ? none : `${n} ${n === 1 ? one : many}`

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
      variant='premium'
      onToggle={() => setIsOpen(!isOpen)}
    >
      <div className='flex flex-col gap-2.5 py-1' data-testid='agent-skills'>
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
            <SettingCard
              description={t`A skill handles one special case, with its own steps. Changes apply to every workflow that uses this agent.`}
              icon='lucide:wand-sparkles'
              title={t`Skills`}
              status={countStatus(
                skills.length,
                t`skill`,
                t`skills`,
                t`None yet`,
              )}
            >
              <AgentTextList items={skills} kind='skill' onChange={onSkills} />
            </SettingCard>
            <SettingCard
              description={t`Short must-do and must-not-do statements.`}
              icon='lucide:list-checks'
              iconClassName='text-orange-10'
              status={countStatus(rules.length, t`rule`, t`rules`, t`None yet`)}
              title={t`Rules`}
            >
              <AgentTextList items={rules} kind='rule' onChange={onRules} />
            </SettingCard>
          </>
        )}
      </div>
    </SettingsSection>
  )
}
