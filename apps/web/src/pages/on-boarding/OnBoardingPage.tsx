import type { NavigateOptions } from '@tanstack/react-router'
import { useNavigate, useParams } from '@tanstack/react-router'
import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useRef } from 'react'
import IconSpinner from '@/components/base/icon/IconSpinner'
import PageEmptyState from '@/components/common/PageEmptyState'
import AuthFooter from '@/layouts/auth/components/AuthFooter'
import authUserStore from '@/stores/authUserStore'
import {
  resolveAuthPath,
  useIsWhiteLabel,
  useWhiteLabelDocumentTitle,
} from '@/utils/whiteLabel'
import PageHeader from './components/PageHeader'
import StepIndicator from './components/StepIndicator'
import StepPersona from './components/StepPersona'
import StepSeven from './components/StepSeven'
import onBoardingStore from './stores/onBoardingStore'

const OnBoardingPage = () => {
  const navigate = useNavigate()
  const { token } = useParams({ strict: false })
  console.log(token)

  useWhiteLabelDocumentTitle('Complete Your Account')

  // The sign-up details only live in memory and the account is created at the last step, so a refresh loses it:
  // start sign-up again instead of failing at the end.
  const isWhiteLabel = useIsWhiteLabel()
  useEffect(() => {
    const { isAuthenticated, signUpUserData } = authUserStore.getState()
    if (isAuthenticated || signUpUserData.email) return
    void navigate({
      replace: true,
      to: resolveAuthPath('/sign-up', isWhiteLabel) as NavigateOptions['to'],
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // No waiting spinner: the account is created on the last step, so the questions open straight away.
  const isLoading = false
  const isTokenValid = true

  const step = onBoardingStore((state) => state.step)
  // 1 when moving to the next step, -1 when going back: the new step slides in from that side.
  const prevStep = useRef(step)
  const dir = step >= prevStep.current ? 1 : -1
  useEffect(() => {
    prevStep.current = step
  }, [step])
  const restart = onBoardingStore((state) => state.restart)

  useEffect(() => {
    restart()
  }, [restart])

  return (
    <div className='relative bg-surface p-6'>
      <StepIndicator />
      <PageHeader isTokenValid={isTokenValid} />

      <div
        className='flex items-center justify-center py-10 xl:py-20'
        style={{ minHeight: 'calc(100dvh - 120px)' }}
      >
        {isLoading && <IconSpinner />}

        {!isLoading && (
          <>
            {!isTokenValid && (
              <PageEmptyState
                description='This link is invalid or has expired. Please request a new invitation.'
                fill={false}
                icon='lucide:link-2-off'
                primaryActionLabel='Go Home'
                title='Invalid link'
                onPrimaryAction={() => navigate({ to: '/' })}
              />
            )}

            {isTokenValid && (
              <div
                className={step === 6 ? 'w-full max-w-165' : 'w-120 max-w-full'}
              >
                <AnimatePresence custom={dir} initial={false} mode='wait'>
                  <motion.div
                    animate={{ opacity: 1, x: 0 }}
                    className='flex flex-col gap-6'
                    custom={dir}
                    exit={{ opacity: 0, x: -dir * 32 }}
                    initial={{ opacity: 0, x: dir * 32 }}
                    key={step}
                    transition={{ duration: 0.28, ease: [0.16, 1, 0.3, 1] }}
                  >
                    {step === 5 && <StepPersona />}
                    {step === 6 && <StepSeven />}
                  </motion.div>
                </AnimatePresence>
              </div>
            )}
          </>
        )}
      </div>

      <AuthFooter />
    </div>
  )
}

OnBoardingPage.displayName = 'OnBoardingPage'
export default OnBoardingPage
