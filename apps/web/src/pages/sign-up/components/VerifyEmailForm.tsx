import type { NavigateOptions } from '@tanstack/react-router'
import { Trans, useLingui } from '@lingui/react/macro'
import { useNavigate } from '@tanstack/react-router'
import { useRef, useState } from 'react'
import { apiRouter } from '@/api/apiRouter'
import Alert from '@/components/base/Alert'
import IconIllustrated from '@/components/base/icon/IconIllustrated'
import InputPin from '@/components/base/inputs/InputPin'
import Title from '@/components/base/Title'
import showToast from '@/components/base/toast/showToast'
import useResendTimer from '@/layouts/auth/hooks/useResendTimer'
import authUserStore from '@/stores/authUserStore'
import { resolveAuthPath, useIsWhiteLabel } from '@/utils/whiteLabel'
import './signUp.css'

interface Props {
  onBack?: () => void
}

const VerifyEmailForm = ({ onBack }: Props) => {
  const { t } = useLingui()
  const navigate = useNavigate()
  const isWhiteLabel = useIsWhiteLabel()
  const { signUpUserData, setSignUpUserData } = authUserStore()

  const email = signUpUserData.email
  const loginType = String(signUpUserData.loginType || 'EZOFIS')

  const [loading, setLoading] = useState(false)
  const [verifyLoading, setVerifyLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const { elapsed, resetTimer } = useResendTimer(t`Didn't get the code? Resend`)
  const [otpValue, setOtpValue] = useState<string | number>('')
  // Stops a second verify while one is running (auto-submit plus Enter or a click).
  const verifyingRef = useRef(false)

  const resendOtp = async () => {
    try {
      setError(null)
      if (!email) {
        setError(
          "We couldn't find your email address. Please start the sign-up process again.",
        )
        return
      }

      setLoading(true)
      const { error } = await apiRouter.sendMailOTP({
        email,
        requiredOTP: true,
      })
      if (error) {
        setError(t`We couldn't send the code. Try again.`)
        return
      }
      resetTimer()
      setOtpValue('')
      showToast({ message: t`New code sent`, variant: 'default' })
    } catch (e: any) {
      setError(t`We couldn't send a new code. Try again.`)
    } finally {
      setLoading(false)
    }
  }

  const verifyOtp = async (code?: string) => {
    if (verifyingRef.current) return
    verifyingRef.current = true
    try {
      setError(null)
      if (!email) {
        setError(
          "We couldn't find your email address. Please start the sign-up process again.",
        )
        return
      }

      const otp = String(code ?? otpValue ?? '').trim()
      if (otp.length !== 6) {
        setError(t`Enter the 6-digit code we sent to your email.`)
        return
      }

      setVerifyLoading(true)
      const { data, error } = await apiRouter.verifyMailOTP({ email, otp })
      if (error || data !== 'Success') {
        setError(t`That code isn't right. Check it and try again.`)
        return
      }

      showToast({ message: t`Email verified`, variant: 'success' })
      setSignUpUserData({ loginType: loginType || 'EZOFIS' })

      navigate({
        to: resolveAuthPath(
          '/account-creation',
          isWhiteLabel,
        ) as NavigateOptions['to'],
      })
    } catch (e: any) {
      setError(t`We couldn't verify your code. Try again.`)
    } finally {
      verifyingRef.current = false
      setVerifyLoading(false)
    }
  }

  // Look follows the sign-up design (ezofis-signup-flow.html): six large boxes, verifies on its own when complete.
  return (
    <div className='mx-auto flex w-full max-w-105 flex-col'>
      <IconIllustrated className='mb-5.5' icon='lucide:mail' />
      <Title
        className='mb-6 text-center'
        descriptionClassName='mt-1.5 text-13/5 text-gray-11'
        level={1}
        title={t`Check your email`}
        description={
          <Trans>
            Enter the 6-digit code sent to{' '}
            <strong className='font-semibold text-gray-13'>{email}</strong>.
            <br />
            We&apos;ll continue automatically.
          </Trans>
        }
      />

      <InputPin
        aria-label='One time code'
        className='su-otp'
        gap={10}
        inputMode='numeric'
        length={6}
        value={otpValue as string}
        autoFocus
        onChange={(v) => setOtpValue(v)}
        onComplete={(v) => verifyOtp(v)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') verifyOtp()
        }}
      />

      {verifyLoading && (
        <p className='mt-3 text-center text-13 text-gray-10'>{t`Checking the code…`}</p>
      )}

      {error && <Alert className='mt-3' text={error} variant='primary' />}

      <p className='mt-5 text-center text-13 text-gray-11'>
        {elapsed !== 0 ? (
          <span>
            <Trans>
              Resend code in{' '}
              <b className='font-semibold text-gray-13'>{elapsed}</b>s
            </Trans>
          </span>
        ) : (
          <button
            className='font-medium text-primary-9 transition-colors hover:text-primary-10 disabled:text-gray-9'
            disabled={loading}
            type='button'
            onClick={resendOtp}
          >
            {loading ? t`Sending…` : t`Resend code`}
          </button>
        )}
        {onBack && (
          <>
            {' · '}
            <button
              className='font-medium text-primary-9 transition-colors hover:text-primary-10'
              type='button'
              onClick={onBack}
            >
              {t`Change email`}
            </button>
          </>
        )}
      </p>
    </div>
  )
}

VerifyEmailForm.displayName = 'VerifyEmailForm'
export default VerifyEmailForm
