import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import { requestPasswordResetCode } from '@/api/v6/passwordReset'
import Alert from '@/components/base/Alert'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import IconIllustrated from '@/components/base/icon/IconIllustrated'
import InputText from '@/components/base/inputs/InputText'
import Title from '@/components/base/Title'
import { isValidEmail } from '@/utils/isValidEmail'
import { useIsWhiteLabel } from '@/utils/whiteLabel'

interface Props {
  email: string
  setEmail: (value: string) => void
  onCodeSent: () => void
}

const ForgotPasswordForm = ({ email, setEmail, onCodeSent }: Props) => {
  const { t } = useLingui()
  const isWhiteLabel = useIsWhiteLabel()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<null | string>(null)

  const sendCode = async () => {
    const cleanEmail = email.trim()
    if (!cleanEmail) {
      setError(t`Enter your email address.`)
      return
    }
    if (!isValidEmail(cleanEmail)) {
      setError(t`Enter a valid email address, like name@company.com.`)
      return
    }

    setError(null)
    setLoading(true)
    const result = await requestPasswordResetCode(cleanEmail)
    setLoading(false)

    if (result.error) {
      setError(result.error)
      return
    }
    // The server answers the same for every address, so go on to the code screen either way.
    setEmail(cleanEmail)
    onCodeSent()
  }

  return (
    <>
      <IconIllustrated icon='lucide:key-round' />
      <Title
        className='text-center'
        description={t`Enter your email and we'll send you a 6-digit code to reset it.`}
        level={1}
        title={t`Forgot your password?`}
      />

      <div className='flex flex-col gap-4'>
        <InputText
          label={t`Email`}
          leftSection={<Icon className='text-gray-8' name='lucide:mail' />}
          placeholder={isWhiteLabel ? 'hello@example.com' : 'hello@ezofis.com'}
          value={email}
          autoFocus
          onChange={(v) => {
            setEmail(v)
            setError(null)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void sendCode()
          }}
        />

        <Button
          className='w-full justify-center'
          label={t`Send code`}
          loading={loading}
          onClick={() => void sendCode()}
        />

        {error && <Alert text={error} variant='primary' />}
      </div>
    </>
  )
}

ForgotPasswordForm.displayName = 'ForgotPasswordForm'
export default ForgotPasswordForm
