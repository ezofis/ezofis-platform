import { useEffect, useState } from 'react'
import Icon from '@/components/base/icon/Icon'
import IconIllustrated from '@/components/base/icon/IconIllustrated'
import InputText from '@/components/base/inputs/InputText'
import authUserStore from '@/stores/authUserStore'
import { saveOnboardingProgress } from '../createAccount'
import onBoardingStore from '../stores/onBoardingStore'
import ProfileQuestions from './ProfileQuestions'
import SetupNav from './SetupNav'
import StepFooter from './StepFooter'
import './setupFlow.css'

// Same question keys as before, so the saved answers do not change.
const EXP_QUESTION = "What's Your Automation Experience?"
const CHAL_QUESTION = 'What Are Your Business Challenges?'

const EXPERIENCE = [
  ['Beginner', 'Just getting started (no automation yet).'],
  ['Intermediate', 'Some workflows automated (team-level).'],
  ['Advanced', 'Department-level automation in place.'],
  ['Enterprise', 'Company-wide automation at scale.'],
] as const

const CHALLENGES = [
  'Time-consuming manual processes',
  'Disconnected systems and data silos',
  'Scaling operations efficiently',
  'Compliance and audit challenges',
  'Poor team collaboration and communication',
  'High costs and frequent errors',
]

/**
 * Personalize (optional), from the sign-up design: one sentence with role, department, size and industry, and
 * "Add more details" for automation experience and biggest challenges.
 */
const StepPersona = () => {
  const answers = onBoardingStore((s) => s.answers)
  const setAnswer = onBoardingStore((s) => s.setAnswer)
  const first = authUserStore((s) => s.signUpUserData.firstName) || ''
  const loginType = String(
    authUserStore.getState().signUpUserData.loginType || '',
  ).toUpperCase()

  const exp = String(answers[EXP_QUESTION] ?? '')
  const chal = Array.isArray(answers[CHAL_QUESTION])
    ? (answers[CHAL_QUESTION] as string[])
    : []
  const otherChal = chal.find((c) => c !== 'Other' && !CHALLENGES.includes(c))
  const [other, setOther] = useState(otherChal ?? '')
  const otherOn = chal.includes('Other') || Boolean(otherChal)
  const [more, setMore] = useState(Boolean(exp || chal.length))

  // Intermediate is the default until the user picks (or clears) one.
  useEffect(() => {
    if (onBoardingStore.getState().answers[EXP_QUESTION] === undefined) {
      setAnswer(EXP_QUESTION, 'Intermediate')
    }
  }, [setAnswer])

  const setChallenges = (list: string[], otherText = other) => {
    const base = list.filter((c) => CHALLENGES.includes(c))
    const withOther = list.includes('Other')
      ? [...base, otherText.trim() || 'Other']
      : base
    setAnswer(CHAL_QUESTION, withOther)
  }
  const toggle = (c: string) => {
    const now = [
      ...chal.filter((x) => CHALLENGES.includes(x)),
      ...(otherOn ? ['Other'] : []),
    ]
    setChallenges(now.includes(c) ? now.filter((x) => x !== c) : [...now, c])
  }

  return (
    <>
      <div className='text-center'>
        <IconIllustrated className='mb-5.5' icon='lucide:user-round-cog' />
        <h1 className='text-20/7 font-semibold text-gray-13'>
          {first
            ? `Hi ${first}, tell us a little about your work`
            : 'Tell us a little about your work'}
        </h1>
        <p className='mt-1.5 text-13/5 text-gray-11'>
          Optional · about 10 seconds · helps us show the right templates first.
        </p>
      </div>

      <SetupNav
        active={2}
        provider={
          loginType === 'GOOGLE'
            ? 'Google'
            : loginType === 'MICROSOFT'
              ? 'Microsoft'
              : undefined
        }
      />

      <div>
        <ProfileQuestions />

        <button
          aria-expanded={more}
          className='sf-more-btn'
          type='button'
          onClick={() => setMore((m) => !m)}
        >
          <Icon
            className='size-3.5'
            name={more ? 'lucide:minus' : 'lucide:plus'}
          />
          {more ? 'Hide extra details' : 'Add more details'}
          <span className='opt'>automation experience &amp; challenges</span>
        </button>

        {more && (
          <div className='space-y-4 pt-2'>
            <div>
              <div className='sf-lbl'>Automation experience</div>
              <div className='sf-seg'>
                {EXPERIENCE.map(([name]) => (
                  <button
                    aria-pressed={exp === name}
                    key={name}
                    type='button'
                    onClick={() =>
                      setAnswer(EXP_QUESTION, exp === name ? '' : name)
                    }
                  >
                    {name}
                  </button>
                ))}
              </div>
              <div className='sf-hint'>
                {EXPERIENCE.find(([n]) => n === exp)?.[1] ?? ''}
              </div>
            </div>

            <div>
              <div className='sf-lbl'>
                Biggest challenges{' '}
                <span className='text-12 font-normal text-gray-9'>
                  pick any
                </span>
              </div>
              <div className='sf-chips'>
                {[...CHALLENGES, 'Other'].map((c) => {
                  const on = c === 'Other' ? otherOn : chal.includes(c)
                  return (
                    <button
                      aria-pressed={on}
                      className='sf-chip'
                      key={c}
                      type='button'
                      onClick={() => toggle(c)}
                    >
                      {on ? '✓' : '+'} {c}
                    </button>
                  )
                })}
              </div>
              {otherOn && (
                <InputText
                  className='mt-3'
                  label='Please specify'
                  placeholder='e.g. Slow approvals'
                  value={other}
                  onChange={(v) => {
                    setOther(v)
                    setChallenges(
                      [...chal.filter((x) => CHALLENGES.includes(x)), 'Other'],
                      v,
                    )
                  }}
                />
              )}
            </div>
          </div>
        )}
      </div>

      {/* Saves the answers, so signing out and in again opens Activate. */}
      <StepFooter
        onNext={() => {
          void saveOnboardingProgress(6)
          onBoardingStore.getState().next()
        }}
      />
    </>
  )
}

StepPersona.displayName = 'StepPersona'
export default StepPersona
