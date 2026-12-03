import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import {
  requestPasswordResetCode,
  resetPassword,
  verifyPasswordResetCode,
} from '@/api/v6/passwordReset'
import Alert from '@/components/base/Alert'
import Button from '@/components/base/button/Button'
import InputPin from '@/components/base/inputs/InputPin'
import InputPassword from '@/components/base/inputs/password/InputPassword'
import showToast from '@/components/base/toast/showToast'
import PasswordRequirements, {
  requirementsConfig,
} from '@/layouts/auth/components/PasswordRequirements'
import authUserStore from '@/stores/authUserStore'

const CODE_LENGTH = 6

/** Emails a 6-digit code (the Forgot Password flow), then sets the new password here without leaving the page. */
const ChangePassword = () => {
  const { t } = useLingui()
  const email = authUserStore((state) => state.session?.email) || ''
  const tenantId = authUserStore((state) => state.session?.tenantId)

  const [codeSent, setCodeSent] = useState(false)
  const [code, setCode] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [sending, setSending] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<null | string>(null)

  const reset = () => {
    setCodeSent(false)
    setCode('')
    setPassword('')
    setConfirmPassword('')
    setError(null)
  }

  const sendCode = async () => {
    if (!email) return
    setSending(true)
    setError(null)
    const result = await requestPasswordResetCode(email)
    setSending(false)
    if (result.error) {
      showToast({ message: result.error, variant: 'error' })
      return
    }
    setCodeSent(true)
    setCode('')
    showToast({
      message: t`We sent a 6-digit code to ${email}.`,
      variant: 'success',
    })
  }

  const submit = async () => {
    if (code.length !== CODE_LENGTH) {
      setError(t`Enter the 6-digit code from the email.`)
      return
    }
    if (requirementsConfig.some((rule) => !rule.regex.test(password))) {
      setError(
        t`Your password doesn't meet the requirements. Check the list below and try again.`,
      )
      return
    }
    if (password !== confirmPassword) {
      setError(t`The passwords don't match. Try again.`)
      return
    }

    setError(null)
    setSaving(true)
    const verified = await verifyPasswordResetCode(email, code)
    if (!verified.data) {
      setSaving(false)
      setError(verified.error)
      return
    }
    const organisation =
      verified.data.organisations.find((o) => o.tenantId === tenantId) ??
      verified.data.organisations[0]
    if (!organisation) {
      setSaving(false)
      setError(t`This account has no password to change.`)
      return
    }
    const result = await resetPassword({
      email,
      newPassword: password,
      resetToken: verified.data.resetToken,
      tenantId: organisation.tenantId,
    })
    setSaving(false)
    if (result.error) {
      setError(result.error)
      return
    }
    reset()
    showToast({
      message: t`Password changed. Use your new password next time you sign in.`,
      variant: 'success',
    })
  }

  return (
    <div className='flex flex-col gap-2'>
      <div className='text-sm font-medium text-gray-13'>{t`Change Password`}</div>
      <div className='flex flex-col gap-4 rounded-[14px] border border-[var(--border-default)] bg-surface p-4'>
        <div className='flex flex-wrap items-center justify-between gap-4'>
          <div className='text-13 text-gray-11'>
            {codeSent
              ? t`Enter the code we sent to ${email} and choose a new password.`
              : t`We'll email you a code to confirm it's you, then you can set a new password.`}
          </div>
          <Button
            color='gray'
            disabled={!email || saving}
            icon='lucide:mail'
            label={codeSent ? t`Resend Code` : t`Send Code`}
            loading={sending}
            variant='outline'
            onClick={sendCode}
          />
        </div>

        {codeSent && (
          <div className='flex flex-col gap-4 border-t border-gray-3 pt-4'>
            {error && <Alert text={error} variant='red' />}
            <InputPin
              aria-label={t`6-digit code`}
              inputMode='numeric'
              length={CODE_LENGTH}
              value={code}
              autoFocus
              onChange={(v) => {
                setCode(v)
                setError(null)
              }}
            />
            <InputPassword
              label={t`New password`}
              value={password}
              required
              onChange={(v) => {
                setPassword(v)
                setError(null)
              }}
            />
            <PasswordRequirements password={password} />
            <InputPassword
              label={t`Confirm password`}
              value={confirmPassword}
              required
              onChange={(v) => {
                setConfirmPassword(v)
                setError(null)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void submit()
              }}
            />
            <div className='flex items-center justify-end gap-2'>
              <Button
                color='gray'
                disabled={saving}
                label={t`Cancel`}
                variant='ghost'
                onClick={reset}
              />
              <Button
                label={t`Change Password`}
                loading={saving}
                onClick={submit}
              />
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

ChangePassword.displayName = 'ChangePassword'
export default ChangePassword
