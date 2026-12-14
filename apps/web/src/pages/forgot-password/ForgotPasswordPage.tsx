import { AnimatePresence } from 'motion/react'
import { useState } from 'react'
import type { VerifiedResetCode } from '@/api/v6/passwordReset'
import AnimateEntrancePop from '@/components/common/animations/AnimateEntrancePop'
import ForgotPasswordForm from './components/ForgotPasswordForm'
import NewPasswordForm from './components/NewPasswordForm'
import VerifyResetCodeForm from './components/VerifyResetCodeForm'

type View = 'code' | 'email' | 'new-password'

/** Forgot password: email, then the 6-digit code from the email, then a new password. */
const ForgotPasswordPage = () => {
  const [email, setEmail] = useState('')
  const [view, setView] = useState<View>('email')
  const [verified, setVerified] = useState<null | VerifiedResetCode>(null)

  const startAgain = () => {
    setVerified(null)
    setView('email')
  }

  return (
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
}

ForgotPasswordPage.displayName = 'ForgotPasswordPage'
export default ForgotPasswordPage
