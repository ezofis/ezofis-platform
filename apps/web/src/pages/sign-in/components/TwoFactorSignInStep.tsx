import { useLingui } from '@lingui/react/macro'
import { QRCodeSVG } from 'qrcode.react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { TwoFactorChallenge } from '@/api/v6/auth'
import { completeTwoFactorLogin } from '@/api/v6/auth'
import Alert from '@/components/base/Alert'
import Button from '@/components/base/button/Button'
import IconIllustrated from '@/components/base/icon/IconIllustrated'
import InputPin from '@/components/base/inputs/InputPin'
import Title from '@/components/base/Title'
import useResendTimer from '@/layouts/auth/hooks/useResendTimer'

const CODE_LENGTH = 6

type Props = {
  challenge: TwoFactorChallenge
  email: string
  persistIdentity?: boolean
  onBack: () => void
  /** Email codes: sign in again with the same password, which sends a new code. */
  onResend?: () => Promise<void>
  onSignedIn: (data: unknown) => Promise<void>
  /** Can't use the authenticator app: email a code instead. */
  onUseEmail?: () => Promise<void>
  /** Checks the code somewhere other than V6 (Classic accounts). Keep it stable between renders. */
  onVerify?: (code: string) => Promise<{ data: unknown; error: string }>
}

/** Second sign-in step when two-factor sign in is on: the code from the authenticator app or the email. */
const TwoFactorSignInStep = ({
  challenge,
  email,
  persistIdentity,
  onBack,
  onResend,
  onSignedIn,
  onUseEmail,
  onVerify,
}: Props) => {
  const { t } = useLingui()
  const [code, setCode] = useState('')
  const [checking, setChecking] = useState(false)
  // The code was right: the app is loading the session and leaving this page.
  const [signingIn, setSigningIn] = useState(false)
  const [resending, setResending] = useState(false)
  const [error, setError] = useState<null | string>(null)
  const submitted = useRef('')
  const content = useRef<HTMLDivElement>(null)
  // The cursor goes back to the first box whenever the code can be typed again.
  const focusCode = () =>
    content.current?.querySelector<HTMLInputElement>('input')?.focus()
  useEffect(() => {
    if (!checking) focusCode()
  }, [checking])
  const { elapsed, resendLabel, resetTimer } = useResendTimer(t`Resend code`)
  const isEmail = challenge.method === 'email'
  const isSms = challenge.method === 'sms'
  const isSetup =
    challenge.method === 'setup' && Boolean(challenge.setupQrCodeUri)
  const sentTo = challenge.sentTo

  // Runs by itself once the sixth digit is in, and from the Verify button / Enter, like the other code screens.
  const verify = useCallback(
    (value: string) => {
      if (value.length !== CODE_LENGTH) {
        setError(t`Enter the 6-digit code.`)
        focusCode()
        return
      }
      if (submitted.current === value) return
      submitted.current = value
      setChecking(true)
      setError(null)
      const check = onVerify
        ? onVerify(value)
        : completeTwoFactorLogin(
            {
              code: value,
              tempToken: challenge.tempToken,
              tenantId: challenge.tenantId,
            },
            { persistIdentity },
          )
      void check.then(async (result) => {
        if (result.error) {
          setChecking(false)
          setError(result.error)
          setCode('')
          submitted.current = ''
          return
        }
        setSigningIn(true)
        await onSignedIn(result.data)
      })
    },
    [challenge, onSignedIn, onVerify, persistIdentity, t],
  )

  useEffect(() => {
    if (code.length === CODE_LENGTH) verify(code)
  }, [code, verify])

  return (
    <>
      <IconIllustrated
        icon={
          isEmail
            ? 'lucide:mail'
            : isSetup
              ? 'lucide:shield-check'
              : isSms
                ? 'lucide:message-square'
                : 'lucide:smartphone'
        }
      />
      <Title
        className='text-center'
        level={1}
        description={
          isEmail
            ? t`We sent a 6-digit code to ${email}.`
            : isSetup
              ? t`Your account needs an authenticator app. Scan this QR code with Google Authenticator, Microsoft Authenticator or a similar app, then enter the 6-digit code it shows. Next time, just enter the code.`
              : isSms
                ? t`We texted a 6-digit code to your mobile number ${sentTo}.`
                : t`Open your authenticator app and enter the 6-digit code for EZOFIS.`
        }
        title={
          isEmail
            ? t`Check your email`
            : isSetup
              ? t`Set up your authenticator app`
              : isSms
                ? t`Check your phone`
                : t`Enter your verification code`
        }
      />

      <div className='flex flex-col gap-4' ref={content}>
        {isSetup ? (
          <div className='flex flex-col items-center gap-2'>
            <div className='rounded-xl border border-gray-3 bg-white p-3'>
              <QRCodeSVG
                aria-label={t`QR code for your authenticator app`}
                level='M'
                size={168}
                value={challenge.setupQrCodeUri}
              />
            </div>
            {challenge.setupKey ? (
              <div className='text-center text-12 text-gray-11'>
                {t`Can't scan? Enter this key in the app:`}
                <div className='mt-1 font-mono text-13 break-all text-gray-13 select-all'>
                  {challenge.setupKey}
                </div>
              </div>
            ) : null}
          </div>
        ) : null}
        <InputPin
          aria-label={t`6-digit code`}
          className='pb-1'
          disabled={checking}
          error={Boolean(error)}
          length={CODE_LENGTH}
          value={code}
          autoFocus
          onChange={(v) => {
            setCode(v)
            // Clearing the boxes after a wrong code also calls onChange(''): keep that error showing.
            if (v) setError(null)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') verify(code)
          }}
        />
        <Button
          className='w-full justify-center'
          disabled={signingIn}
          label={signingIn ? t`Signing you in…` : t`Verify`}
          loading={checking}
          onClick={() => verify(code)}
        />
        {error && <Alert text={error} variant='primary' />}
        <div className='-mt-2 flex flex-col'>
          {(isEmail || isSms) && onResend ? (
            <Button
              className='w-full justify-center'
              disabled={elapsed !== 0 || checking}
              label={resendLabel}
              loading={resending}
              variant='ghost'
              onClick={async () => {
                setResending(true)
                setError(null)
                setCode('')
                submitted.current = ''
                await onResend()
                resetTimer()
                setResending(false)
                focusCode()
              }}
            />
          ) : null}
          {onUseEmail ? (
            <Button
              className='w-full justify-center'
              color='gray'
              disabled={checking}
              label={t`Can't use your app? Email me a code`}
              loading={resending}
              variant='ghost'
              onClick={async () => {
                setResending(true)
                setError(null)
                setCode('')
                submitted.current = ''
                await onUseEmail()
                setResending(false)
                focusCode()
              }}
            />
          ) : null}
          <Button
            className='w-full justify-center'
            color='gray'
            disabled={checking}
            icon='lucide:arrow-left'
            label={t`Back to sign in`}
            variant='ghost'
            onClick={onBack}
          />
        </div>
      </div>
    </>
  )
}

TwoFactorSignInStep.displayName = 'TwoFactorSignInStep'
export default TwoFactorSignInStep
