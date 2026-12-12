import { useLingui } from '@lingui/react/macro'
import { useCallback, useMemo, useState } from 'react'
import type { ClassicMfaChallenge } from '@/api/v5/classicAuth'
import type { TwoFactorChallenge } from '@/api/v6/auth'
import { loginClassic, verifyClassicMfa } from '@/api/v5/classicAuth'
import showToast from '@/components/base/toast/showToast'
import { maskEmail, maskMobile } from '../utils/maskContact'
import TwoFactorSignInStep from './TwoFactorSignInStep'

export type ClassicMfaSignIn = {
  challenge: ClassicMfaChallenge
  email: string
  password: string
  tenantId?: number | string
}

type Props = {
  signIn: ClassicMfaSignIn
  onBack: () => void
  onSignedIn: (identity: unknown) => void
}

const getSetupKey = (uri: string) => /[?&]secret=([^&]+)/i.exec(uri)?.[1] ?? ''

/** The code step for a Classic (V5) account with extra verification, checked by Classic's own API. */
const ClassicTwoFactorStep = ({ signIn, onBack, onSignedIn }: Props) => {
  const { t } = useLingui()
  const { challenge, email, password, tenantId } = signIn
  // Someone without their authenticator app can ask for an emailed code instead.
  const [byEmail, setByEmail] = useState(false)
  const method = byEmail ? 'email' : challenge.method
  const usesApp = method === 'authenticator' || method === 'setup'
  const { destination, setupQrCodeUri } = challenge

  const shownChallenge = useMemo<TwoFactorChallenge>(
    () => ({
      expiresInSeconds: 0,
      message: '',
      method,
      sentTo: method === 'sms' ? maskMobile(destination) : '',
      tempToken: '',
      tenantId: String(tenantId ?? ''),
      setupKey: getSetupKey(setupQrCodeUri),
      setupQrCodeUri,
    }),
    [destination, method, setupQrCodeUri, tenantId],
  )

  const verify = useCallback(
    (code: string) =>
      verifyClassicMfa({ challenge, code, email, password }, tenantId),
    [challenge, email, password, tenantId],
  )

  // Signing in again is how Classic sends a new code.
  const sendCode = async (isResetPWD: boolean) => {
    const { error, mfa } = await loginClassic(
      { email, isResetPWD, password },
      tenantId,
    )
    if (error || !mfa) {
      showToast({
        message: error || t`We couldn't send a new code. Please try again.`,
        variant: 'error',
      })
      return false
    }
    showToast({ message: t`New code sent`, variant: 'success' })
    return true
  }

  return (
    <TwoFactorSignInStep
      challenge={shownChallenge}
      email={maskEmail(destination || email)}
      onBack={onBack}
      onResend={
        usesApp
          ? undefined
          : async () => {
              await sendCode(byEmail)
            }
      }
      onSignedIn={async (identity) => onSignedIn(identity)}
      onUseEmail={
        method === 'authenticator'
          ? async () => {
              if (await sendCode(true)) setByEmail(true)
            }
          : undefined
      }
      onVerify={verify}
    />
  )
}

ClassicTwoFactorStep.displayName = 'ClassicTwoFactorStep'
export default ClassicTwoFactorStep
