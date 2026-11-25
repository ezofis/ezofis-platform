import { useLingui } from '@lingui/react/macro'
import { Link } from '@tanstack/react-router'
import { AnimatePresence } from 'motion/react'
import { useState } from 'react'
import type { VerifiedResetCode } from '@/api/v6/passwordReset'
import AnimateEntrancePop from '@/components/common/animations/AnimateEntrancePop'
import { useIsMobile } from '@/pages/mobile'
import { AuthHeroShell } from '@/pages/mobile/features/auth/AuthHeroShell'
import ForgotPasswordForm from './components/ForgotPasswordForm'
import NewPasswordForm from './components/NewPasswordForm'
import VerifyResetCodeForm from './components/VerifyResetCodeForm'

type View = 'code' | 'email' | 'new-password'

/** Forgot password: email, then the 6-digit code from the email, then a new password. */
const ForgotPasswordPage = () => {
  const { t } = useLingui()
  const isMobile = useIsMobile()
  const [email, setEmail] = useState('')
  const [view, setView] = useState<View>('email')
  const [verified, setVerified] = useState<null | VerifiedResetCode>(null)

  const startAgain = () => {
    setVerified(null)
    setView('email')
  }

  const steps = (
    <AnimatePresence initial={false} mode='wait'>
      <AnimateEntrancePop key={view}>
        {view === 'email' && (
          <ForgotPasswordForm
            email={email}
            setEmail={setEmail}
            onCodeSent={() => setView('code')}
          />
        )}
        {view === 'code' && (
          <VerifyResetCodeForm
            email={email}
            onBack={startAgain}
            onVerified={(result) => {
              setVerified(result)
              setView('new-password')
            }}
          />
        )}
        {view === 'new-password' && verified && (
          <NewPasswordForm
            email={email}
            organisations={verified.organisations}
            resetToken={verified.resetToken}
            onStartAgain={startAgain}
          />
        )}
      </AnimateEntrancePop>
    </AnimatePresence>
  )

  if (!isMobile) return steps

  // Phones get the same frame as the other phone auth screens, with a way back.
  return (
    <AuthHeroShell>
      {steps}
      <p className='mt-5 text-center text-12 text-text-muted'>
        <Link
          className='font-semibold text-accent-primary transition-opacity hover:opacity-90'
          to='/sign-in'
        >
          {t`Back to sign in`}
        </Link>
      </p>
    </AuthHeroShell>
  )
}

ForgotPasswordPage.displayName = 'ForgotPasswordPage'
export default ForgotPasswordPage
