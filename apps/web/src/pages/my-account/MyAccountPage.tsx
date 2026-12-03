import { msg } from '@lingui/core/macro'
import { useLingui } from '@lingui/react/macro'
import { useNavigate, useParams } from '@tanstack/react-router'
import { AnimatePresence } from 'motion/react'
import { useEffect, useMemo, useState } from 'react'
import type { SettingsWizardStep } from '@/pages/settings/components/SettingsWizardLayout'
import { AnimateFadeIn } from '@/components/common/animations'
import SettingsWizardLayout from '@/pages/settings/components/SettingsWizardLayout'
import authUserStore from '@/stores/authUserStore'
import Profile from './components/profile/Profile'
import Security from './components/security/Security'

const ACCOUNT_STEPS = [
  {
    description: msg`Your photo and personal details`,
    guide: {
      description: msg`Keep your name and photo up to date so teammates recognize you across requests, folders and workflows.`,
      title: msg`Your profile`,
    },
    icon: 'tabler:user',
    slug: 'profile',
    title: msg`Profile`,
  },
  {
    description: msg`Password and two-factor sign in`,
    guide: {
      description: msg`Reset your password by email and choose how you receive verification codes when you sign in.`,
      title: msg`Secure your account`,
    },
    icon: 'tabler:shield-lock',
    slug: 'security',
    title: msg`Security`,
  },
] as const

const getSessionName = () => {
  const session = authUserStore.getState().session
  if (!session) return ''
  return (
    session.name ||
    (session.firstName
      ? `${session.firstName} ${session.lastName || ''}`.trim()
      : '')
  )
}

const MyAccountPage = () => {
  const { i18n } = useLingui()
  const { slug } = useParams({ strict: false })
  const navigate = useNavigate()
  const session = authUserStore((state) => state.session)

  const [fullName, setFullName] = useState(getSessionName)
  const [dob, setDob] = useState<string | null>(null)

  useEffect(() => {
    setFullName(getSessionName())
  }, [session])

  const stepIndex = ACCOUNT_STEPS.findIndex((step) => step.slug === slug)
  const activeStep = stepIndex === -1 ? 0 : stepIndex

  const goto = (index: number) => {
    const step = ACCOUNT_STEPS[index]
    if (!step) return
    navigate({ params: { slug: step.slug }, to: '/my-account/{-$slug}' })
  }

  // Old links (Preferences, Branding, Review) and unknown slugs open the Profile step.
  useEffect(() => {
    if (stepIndex !== -1) return
    navigate({
      params: { slug: 'profile' },
      replace: true,
      to: '/my-account/{-$slug}',
    })
  }, [navigate, stepIndex])

  const steps = useMemo<SettingsWizardStep[]>(
    () =>
      ACCOUNT_STEPS.map((step, idx) => ({
        clickable: true,
        description: i18n._(step.description),
        disabled: false,
        guide: step.guide,
        icon: step.icon,
        id: idx,
        label: i18n._(step.title),
      })),
    [i18n],
  )

  const isLastStep = activeStep === ACCOUNT_STEPS.length - 1

  return (
    <SettingsWizardLayout
      activeStep={activeStep}
      headerTitle={ACCOUNT_STEPS[activeStep].title}
      isNextHidden={isLastStep}
      steps={steps}
      hideHeader
      onBack={() => goto(activeStep - 1)}
      onNext={() => goto(activeStep + 1)}
      onStepChange={goto}
    >
      <AnimatePresence initial={false} mode='wait'>
        {activeStep === 0 && (
          <AnimateFadeIn className='flex flex-col gap-6 md:gap-7' key='profile'>
            <Profile
              dob={dob}
              fullName={fullName}
              onDobChange={setDob}
              onFullNameChange={setFullName}
            />
          </AnimateFadeIn>
        )}
        {activeStep === 1 && (
          <AnimateFadeIn
            className='flex flex-col gap-6 md:gap-7'
            key='security'
          >
            <Security />
          </AnimateFadeIn>
        )}
      </AnimatePresence>
    </SettingsWizardLayout>
  )
}

MyAccountPage.displayName = 'MyAccountPage'
export default MyAccountPage
