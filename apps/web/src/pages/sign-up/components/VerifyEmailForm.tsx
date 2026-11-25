import type { NavigateOptions } from '@tanstack/react-router'
import { Trans, useLingui } from '@lingui/react/macro'
import { useNavigate } from '@tanstack/react-router'
import { useRef, useState } from 'react'
import { apiRouter } from '@/api/apiRouter'
import Alert from '@/components/base/Alert'
import Button from '@/components/base/button/Button'
import IconIllustrated from '@/components/base/icon/IconIllustrated'
import InputPin from '@/components/base/inputs/InputPin'
import Title from '@/components/base/Title'
import showToast from '@/components/base/toast/showToast'
import useResendTimer from '@/layouts/auth/hooks/useResendTimer'
import authUserStore from '@/stores/authUserStore'
import { resolveAuthPath, useIsWhiteLabel } from '@/utils/whiteLabel'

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

  const { elapsed, resendLabel, resetTimer } = useResendTimer(
    t`Didn't get the code? Resend`,
  )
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
          '/reset-password',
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

  return (
    <>
      <IconIllustrated icon='lucide:mail-check' />
      <Title
        className='text-center'
        level={1}
        title='Verify your email'
        description={
          <Trans>
            We've sent a 6-digit code to{' '}
            <strong className='font-semibold text-gray-13'>{email}</strong>
          </Trans>
        }
      />

      <div className='-mt-2 flex flex-col gap-4'>
        <InputPin
          // label={`Please enter the OTP sent to '${email}'`}
          aria-label='One time code'
          className='pb-1'
          inputMode='numeric'
          // placeholder='enter your otp'
          length={6}
          value={otpValue as string}
          autoFocus
          // maxLength={6}
          onChange={(v) => setOtpValue(v)}
          onComplete={(v) => verifyOtp(v)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') verifyOtp()
          }}
        />

        <Button
          className='w-full justify-center'
          label='Verify'
          loading={verifyLoading}
          onClick={() => verifyOtp()}
        />

        {error && <Alert text={error} variant='primary' />}

        <div className='-mt-2 flex flex-col'>
          <Button
            className='w-full justify-center'
            disabled={elapsed !== 0}
            label={elapsed !== 0 ? resendLabel : t`Resend code`}
            loading={loading}
            variant='ghost'
            onClick={resendOtp}
          />

          {onBack && (
            <Button
              className='w-full justify-center'
              color='gray'
              label='Try with a different email'
              variant='ghost'
              onClick={onBack}
            />
          )}
        </div>
      </div>
    </>
  )
}

VerifyEmailForm.displayName = 'VerifyEmailForm'
export default VerifyEmailForm
