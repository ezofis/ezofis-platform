import { useMsal } from '@azure/msal-react'
import { useLingui } from '@lingui/react/macro'
import { useGoogleLogin } from '@react-oauth/google'
import { useState } from 'react'
import {
  formLinkError,
  sendFormCode,
  signInToFormWith,
  verifyFormCode,
} from '@/api/v6/formLink'
import Alert from '@/components/base/Alert'
import Button from '@/components/base/button/Button'
import GoogleButton from '@/components/base/button/GoogleButton'
import MicrosoftButton from '@/components/base/button/MicrosoftButton'
import Divider from '@/components/base/Divider'
import Icon from '@/components/base/icon/Icon'
import InputPin from '@/components/base/inputs/InputPin'
import InputText from '@/components/base/inputs/InputText'
import useResendTimer from '@/layouts/auth/hooks/useResendTimer'

type Props = {
  formId: string
  linkKey: string
  tenantId: string
  /** The pass opens this form only; it is not an EZOFIS sign-in. */
  onSignedIn: (pass: string) => void
}

const isEmail = (value: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)

/**
 * Sign-in on a shared form whose owner asks for it: Google, Microsoft, or a
 * code sent by email. Pop-ups are used, so it also works in an embedded form.
 */
const FormVisitorSignIn = ({
  formId,
  linkKey,
  tenantId,
  onSignedIn,
}: Props) => {
  const { t } = useLingui()
  const { instance: msal } = useMsal()
  const [step, setStep] = useState<'code' | 'start'>('start')
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const { elapsed, resendLabel, resetTimer } = useResendTimer(
    t`Send a new code`,
  )
  const address = email.trim()
  const link = { formId, key: linkKey, tenantId }

  const run = async (work: () => Promise<void>, fallback: string) => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await work()
    } catch (e) {
      setError(formLinkError(e, fallback))
    } finally {
      setBusy(false)
    }
  }

  const google = useGoogleLogin({
    scope: 'openid profile email',
    onError: () =>
      setError(t`We couldn't sign you in with Google. Please try again.`),
    onSuccess: ({ access_token: accessToken }) =>
      void run(
        async () => {
          const response = await fetch(
            'https://www.googleapis.com/oauth2/v3/userinfo',
            { headers: { Authorization: `Bearer ${accessToken}` } },
          )
          const profile = (await response.json()) as { email?: string }
          onSignedIn(
            await signInToFormWith(link, {
              accessToken,
              email: String(profile.email || ''),
              provider: 'google',
            }),
          )
        },
        t`We couldn't sign you in with Google. Please try again.`,
      ),
  })

  const microsoft = () =>
    run(
      async () => {
        const result = await msal.loginPopup({
          prompt: 'select_account',
          scopes: ['user.read'],
        })
        onSignedIn(
          await signInToFormWith(link, {
            accessToken: result.accessToken,
            email: String(result.account?.username || ''),
            idToken: result.idToken,
            provider: 'microsoft',
          }),
        )
      },
      t`We couldn't sign you in with Microsoft. Please try again.`,
    )

  const sendCode = () => {
    if (!isEmail(address)) {
      setError(t`Enter a valid email address.`)
      return
    }
    void run(
      async () => {
        await sendFormCode(link, address)
        setCode('')
        setStep('code')
        resetTimer()
      },
      t`The code could not be sent. Try again.`,
    )
  }

  const checkCode = () => {
    if (code.length !== 6) {
      setError(t`Enter the 6-digit code.`)
      return
    }
    void run(
      async () => onSignedIn(await verifyFormCode(link, address, code)),
      t`The code could not be checked. Try again.`,
    )
  }

  return (
    <div className='mx-auto flex w-full max-w-sm flex-col gap-4 text-left'>
      <div className='flex flex-col items-center gap-2 text-center'>
        <span className='flex size-12 items-center justify-center rounded-full bg-primary-3 text-primary-11'>
          <Icon
            className='size-6'
            name={step === 'code' ? 'lucide:mail-check' : 'lucide:lock-keyhole'}
          />
        </span>
        <h2 className='text-15 font-semibold text-gray-13'>
          {step === 'code' ? t`Enter your code` : t`Sign in to open this form`}
        </h2>
        <p className='text-13 text-gray-10'>
          {step === 'code'
            ? t`We sent a 6-digit code to ${address}.`
            : t`The person who shared it will see your email with your answers.`}
        </p>
      </div>

      {error ? <Alert text={error} variant='red' /> : null}

      {step === 'start' ? (
        <>
          <div className='flex flex-col gap-3'>
            <GoogleButton onClick={() => google()} />
            <MicrosoftButton onClick={() => void microsoft()} />
          </div>
          <Divider label={t`Or`} />
          <form
            className='flex flex-col gap-3'
            onSubmit={(event) => {
              event.preventDefault()
              sendCode()
            }}
          >
            <InputText
              autoComplete='email'
              label={t`Email`}
              placeholder={t`you@company.com`}
              type='email'
              value={email}
              onChange={setEmail}
            />
            <Button
              className='w-full justify-center'
              label={t`Send code`}
              loading={busy}
              size='lg'
              type='submit'
            />
          </form>
        </>
      ) : (
        <form
          className='flex flex-col gap-3'
          onSubmit={(event) => {
            event.preventDefault()
            checkCode()
          }}
        >
          <InputPin
            aria-label={t`6-digit code`}
            length={6}
            value={code}
            onChange={setCode}
          />
          <Button
            className='w-full justify-center'
            label={t`Open form`}
            loading={busy}
            size='lg'
            type='submit'
          />
          <div className='flex items-center justify-between'>
            <Button
              color='gray'
              label={t`Go back`}
              size='sm'
              variant='ghost'
              onClick={() => {
                setError('')
                setStep('start')
              }}
            />
            <Button
              color='gray'
              disabled={elapsed > 0}
              label={resendLabel}
              size='sm'
              variant='ghost'
              onClick={sendCode}
            />
          </div>
        </form>
      )}
    </div>
  )
}

export default FormVisitorSignIn
