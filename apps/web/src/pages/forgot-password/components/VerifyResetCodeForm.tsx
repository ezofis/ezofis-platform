import { useLingui } from '@lingui/react/macro'
import { useRef, useState } from 'react'
import type { VerifiedResetCode } from '@/api/v6/passwordReset'
import {
  requestPasswordResetCode,
  verifyPasswordResetCode,
} from '@/api/v6/passwordReset'
import Alert from '@/components/base/Alert'
import Button from '@/components/base/button/Button'
import IconIllustrated from '@/components/base/icon/IconIllustrated'
import InputPin from '@/components/base/inputs/InputPin'
import Title from '@/components/base/Title'
import showToast from '@/components/base/toast/showToast'
import useResendTimer from '@/layouts/auth/hooks/useResendTimer'

interface Props {
  email: string
  onBack: () => void
  onVerified: (result: VerifiedResetCode) => void
}

const CODE_LENGTH = 6

const VerifyResetCodeForm = ({ email, onBack, onVerified }: Props) => {
  const { t } = useLingui()
  const [code, setCode] = useState('')
  const [error, setError] = useState<null | string>(null)
  const [verifying, setVerifying] = useState(false)
  const [resending, setResending] = useState(false)
  // Stops a second check while one runs (auto-submit plus Enter or a click).
  const verifyingRef = useRef(false)
  const { elapsed, resendLabel, resetTimer } = useResendTimer(t`Resend code`)

  const verify = async (value?: string) => {
    if (verifyingRef.current) return
    const entered = (value ?? code).trim()
    if (entered.length !== CODE_LENGTH) {
      setError(t`Enter the 6-digit code we sent to your email.`)
      return
    }

    verifyingRef.current = true
    setError(null)
    setVerifying(true)
    try {
      const result = await verifyPasswordResetCode(email, entered)
      if (result.error || !result.data) {
        setError(
          result.error || t`That code isn't right. Check it and try again.`,
        )
        return
      }
      onVerified(result.data)
    } finally {
      verifyingRef.current = false
      setVerifying(false)
    }
  }

  const resend = async () => {
    setError(null)
    setResending(true)
    const result = await requestPasswordResetCode(email)
    setResending(false)
    if (result.error) {
      setError(result.error)
      return
    }
    resetTimer()
    setCode('')
    showToast({ message: t`New code sent`, variant: 'default' })
  }

  return (
    <>
      <IconIllustrated icon='lucide:mail-check' />
      <Title
        className='text-center'
        description={t`If ${email} has an account, we've sent it a 6-digit code.`}
        level={1}
        title={t`Check your email`}
      />

      <div className='-mt-2 flex flex-col gap-4'>
        <InputPin
          aria-label={t`6-digit code`}
          className='pb-1'
          inputMode='numeric'
          length={CODE_LENGTH}
          value={code}
          autoFocus
          onChange={(v) => {
            setCode(v)
            setError(null)
          }}
          onComplete={(v) => void verify(v)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void verify()
          }}
        />

        <Button
          className='w-full justify-center'
          label={t`Verify`}
          loading={verifying}
          onClick={() => void verify()}
        />

        {error && <Alert text={error} variant='primary' />}

        <div className='-mt-2 flex flex-col'>
          <Button
            className='w-full justify-center'
            disabled={elapsed !== 0}
            label={resendLabel}
            loading={resending}
            variant='ghost'
            onClick={() => void resend()}
          />
          <Button
            className='w-full justify-center'
            color='gray'
            label={t`Use a different email`}
            variant='ghost'
            onClick={onBack}
          />
        </div>
      </div>
    </>
  )
}

VerifyResetCodeForm.displayName = 'VerifyResetCodeForm'
export default VerifyResetCodeForm
