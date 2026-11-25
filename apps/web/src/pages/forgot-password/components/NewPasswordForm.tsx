import type { NavigateOptions } from '@tanstack/react-router'
import { useLingui } from '@lingui/react/macro'
import { useNavigate } from '@tanstack/react-router'
import { useState } from 'react'
import type { ResetOrganisation } from '@/api/v6/passwordReset'
import { resetPassword } from '@/api/v6/passwordReset'
import Alert from '@/components/base/Alert'
import Button from '@/components/base/button/Button'
import IconIllustrated from '@/components/base/icon/IconIllustrated'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputPassword from '@/components/base/inputs/password/InputPassword'
import Title from '@/components/base/Title'
import showToast from '@/components/base/toast/showToast'
import PasswordRequirements, {
  requirementsConfig,
} from '@/layouts/auth/components/PasswordRequirements'
import { resolveAuthPath, useIsWhiteLabel } from '@/utils/whiteLabel'

interface Props {
  email: string
  organisations: ResetOrganisation[]
  resetToken: string
  onStartAgain: () => void
}

const NewPasswordForm = ({
  email,
  organisations,
  resetToken,
  onStartAgain,
}: Props) => {
  const { t } = useLingui()
  const navigate = useNavigate()
  const isWhiteLabel = useIsWhiteLabel()

  const [organisation, setOrganisation] = useState(organisations[0] ?? null)
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<null | string>(null)
  const [expired, setExpired] = useState(false)

  const submit = async () => {
    if (!organisation) return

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
    setLoading(true)
    const result = await resetPassword({
      email,
      newPassword: password,
      resetToken,
      tenantId: organisation.tenantId,
    })
    setLoading(false)

    if (result.error) {
      setError(result.error)
      setExpired(result.failure === 'session_expired')
      return
    }

    showToast({
      message: t`Password changed. Sign in with your new password.`,
      variant: 'success',
    })
    navigate({
      search: { email } as never,
      to: resolveAuthPath('/sign-in', isWhiteLabel) as NavigateOptions['to'],
    })
  }

  return (
    <>
      <IconIllustrated icon='lucide:lock' />
      <Title
        className='text-center'
        description={t`Choose a password you haven't used before.`}
        level={1}
        title={t`Set a new password`}
      />

      <div className='flex flex-col gap-4'>
        {organisations.length > 1 && (
          <InputSelect
            label={t`Organisation`}
            options={organisations.map((o) => ({
              id: o.tenantId,
              name: o.name,
            }))}
            value={
              organisation
                ? { id: organisation.tenantId, name: organisation.name }
                : null
            }
            onChange={(option) =>
              setOrganisation(
                organisations.find((o) => o.tenantId === option?.id) ??
                  organisation,
              )
            }
          />
        )}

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

        <Button
          className='w-full justify-center'
          label={t`Reset password`}
          loading={loading}
          onClick={() => void submit()}
        />

        {error && <Alert text={error} variant='primary' />}

        {expired && (
          <Button
            className='w-full justify-center'
            label={t`Get a new code`}
            variant='ghost'
            onClick={onStartAgain}
          />
        )}
      </div>
    </>
  )
}

NewPasswordForm.displayName = 'NewPasswordForm'
export default NewPasswordForm
