import { useLingui } from '@lingui/react/macro'
import { useQueryClient } from '@tanstack/react-query'
import { QRCodeSVG } from 'qrcode.react'
import { useCallback, useState } from 'react'
import type { TwoFactorSetup } from '@/api/v6/twoFactor'
import {
  disableTwoFactor,
  enableEmailTwoFactor,
  enableSmsTwoFactor,
  enableTwoFactor,
  sendTwoFactorEmailCode,
  sendTwoFactorSmsCode,
  startTwoFactorSetup,
} from '@/api/v6/twoFactor'
import Alert from '@/components/base/Alert'
import Badge from '@/components/base/Badge'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import showToast from '@/components/base/toast/showToast'
import authUserStore from '@/stores/authUserStore'
import useTwoFactorStatus, { twoFactorStatusKey } from '../useTwoFactorStatus'
import CodeEntry from './CodeEntry'

/** What is open: setting up the app, turning email or text codes on, or turning 2FA off. */
type Mode = 'disable' | 'email' | 'idle' | 'setup' | 'sms'

const MethodCard = ({
  action,
  badge,
  children,
  description,
  icon,
  title,
}: {
  action?: React.ReactNode
  badge?: React.ReactNode
  children?: React.ReactNode
  description: string
  icon: string
  title: string
}) => (
  <div className='flex flex-col rounded-[14px] border border-[var(--border-default)] bg-surface'>
    <div className='flex flex-wrap items-center gap-3 p-4'>
      <div className='flex size-10 shrink-0 items-center justify-center rounded-xl border border-gray-2 bg-gray-1 text-gray-11'>
        <Icon className='size-5' name={icon} />
      </div>
      <div className='min-w-0 flex-1 space-y-1 text-13'>
        <div className='flex items-center gap-2 font-medium text-gray-13'>
          {title}
          {badge}
        </div>
        <div className='text-gray-11'>{description}</div>
      </div>
      {action}
    </div>
    {children ? (
      <div className='border-t border-gray-3 p-4 sm:px-5'>{children}</div>
    ) : null}
  </div>
)

const TwoFactorAuthentication = () => {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const userId = authUserStore((state) => state.session?.id)
  const email = authUserStore((state) => state.session?.email) || ''
  const { data: status, isError, isLoading } = useTwoFactorStatus()

  const [mode, setMode] = useState<Mode>('idle')
  const [setup, setSetup] = useState<null | TwoFactorSetup>(null)
  // Which button is waiting on the server, so only that one shows a spinner.
  const [busy, setBusy] = useState<
    'disable' | 'email' | 'setup' | 'sms' | null
  >(null)
  // The masked number the last text went to ("•••• 7876").
  const [smsTo, setSmsTo] = useState('')

  const authenticatorOn = Boolean(
    status?.enabled && status.method === 'authenticator',
  )
  const emailOn = Boolean(status?.enabled && status.method === 'email')
  const smsOn = Boolean(status?.enabled && status.method === 'sms')
  const anyOn = Boolean(status?.enabled)

  const close = useCallback(() => {
    setMode('idle')
    setSetup(null)
  }, [])

  const finish = useCallback(
    async (message: string) => {
      close()
      await queryClient.invalidateQueries({
        queryKey: twoFactorStatusKey(userId),
      })
      showToast({ message, variant: 'success' })
    },
    [close, queryClient, userId],
  )

  const sendEmailCode = async () => {
    const result = await sendTwoFactorEmailCode()
    if (result.error) {
      showToast({ message: result.error, variant: 'error' })
      return false
    }
    showToast({
      message: t`We sent a 6-digit code to ${email}.`,
      variant: 'success',
    })
    return true
  }

  const sendSmsCode = async () => {
    const result = await sendTwoFactorSmsCode()
    if (result.error) {
      showToast({
        message: result.error,
        variant: 'error',
      })
      return false
    }
    const to = result.to
    setSmsTo(to)
    showToast({
      message: t`We texted a 6-digit code to ${to}.`,
      variant: 'success',
    })
    return true
  }

  const openSms = async () => {
    setBusy('sms')
    const sent = await sendSmsCode()
    setBusy(null)
    if (sent) setMode('sms')
  }

  const openSetup = async () => {
    setBusy('setup')
    const result = await startTwoFactorSetup()
    setBusy(null)
    if (!result.data) {
      showToast({ message: result.error, variant: 'error' })
      return
    }
    setSetup(result.data)
    setMode('setup')
  }

  const openEmail = async () => {
    setBusy('email')
    const sent = await sendEmailCode()
    setBusy(null)
    if (sent) setMode('email')
  }

  const openDisable = async () => {
    if (emailOn || smsOn) {
      setBusy('disable')
      const sent = emailOn ? await sendEmailCode() : await sendSmsCode()
      setBusy(null)
      if (!sent) return
    }
    setMode('disable')
  }

  const submitSetup = useCallback(
    async (code: string) => {
      const result = await enableTwoFactor(code)
      if (result.error) return result.error
      await finish(
        t`Two-factor sign in is on. You'll enter a code from your app when you sign in.`,
      )
      return ''
    },
    [finish, t],
  )

  const submitEmail = useCallback(
    async (code: string) => {
      const result = await enableEmailTwoFactor(code)
      if (result.error) return result.error
      await finish(
        t`Two-factor sign in is on. We'll email you a code when you sign in.`,
      )
      return ''
    },
    [finish, t],
  )

  const submitSms = useCallback(
    async (code: string) => {
      const result = await enableSmsTwoFactor(code)
      if (result.error) return result.error
      await finish(
        t`Two-factor sign in is on. We'll text you a code when you sign in.`,
      )
      return ''
    },
    [finish, t],
  )

  const submitDisable = useCallback(
    async (code: string) => {
      const result = await disableTwoFactor(code)
      if (result.error) return result.error
      await finish(t`Two-factor sign in is off.`)
      return ''
    },
    [finish, t],
  )

  const onBadge = <Badge color='green' label={t`On`} />
  const canAct = mode === 'idle' && !isLoading && !isError

  const resendLink = (
    <Button
      color='gray'
      label={t`Resend code`}
      size='sm'
      variant='ghost'
      onClick={() => void sendEmailCode()}
    />
  )

  const resendSms = (
    <Button
      color='gray'
      label={t`Resend code`}
      size='sm'
      variant='ghost'
      onClick={() => void sendSmsCode()}
    />
  )

  return (
    <div className='flex flex-col gap-2'>
      <div className='flex items-center gap-2 text-sm font-medium text-gray-13'>
        {t`Two Factor Authentication`}
        {isLoading ? null : status?.enabled ? (
          onBadge
        ) : (
          <Badge color='gray' label={t`Off`} />
        )}
      </div>
      <div className='text-13 text-gray-11'>
        {t`Ask for a verification code after your password when you sign in. Choose one method.`}
      </div>
      {isError && (
        <Alert
          text={t`We couldn't load your two-factor settings. Reload the page to try again.`}
          variant='red'
        />
      )}

      <div className='mt-1 flex flex-col gap-3'>
        <MethodCard
          badge={authenticatorOn ? onBadge : null}
          description={t`Use an app such as Microsoft or Google Authenticator to get a code`}
          icon='lucide:smartphone'
          title={t`Authenticator App`}
          action={
            !canAct ? null : authenticatorOn ? (
              <Button
                color='red'
                label={t`Turn Off`}
                variant='outline'
                onClick={() => void openDisable()}
              />
            ) : (
              <Button
                disabled={busy !== null}
                label={anyOn ? t`Use Instead` : t`Set Up`}
                loading={busy === 'setup'}
                variant='outline'
                onClick={() => void openSetup()}
              />
            )
          }
        >
          {mode === 'setup' && setup ? (
            <div className='flex flex-col items-center gap-4 text-center'>
              <div className='flex flex-col items-center gap-1'>
                <div className='text-13 font-medium text-gray-13'>
                  {t`1. Scan the QR code`}
                </div>
                <div className='text-13 text-gray-11'>
                  {t`Open your authenticator app, add an account and scan this code.`}
                </div>
              </div>
              <div className='rounded-xl border border-gray-3 bg-white p-3'>
                <QRCodeSVG
                  aria-label={t`QR code for your authenticator app`}
                  level='M'
                  size={152}
                  value={setup.qrCodeUri}
                />
              </div>
              <CodeEntry
                label={t`2. Enter the 6-digit code from the app`}
                onCancel={close}
                onSubmit={submitSetup}
              />
            </div>
          ) : mode === 'disable' && authenticatorOn ? (
            <CodeEntry
              label={t`Enter the current code from your authenticator app to turn it off`}
              onCancel={close}
              onSubmit={submitDisable}
            />
          ) : null}
        </MethodCard>

        <MethodCard
          badge={emailOn ? onBadge : null}
          description={t`Send a code to ${email}`}
          icon='lucide:mail'
          title={t`Email`}
          action={
            !canAct ? null : emailOn ? (
              <Button
                color='red'
                disabled={busy !== null}
                label={t`Turn Off`}
                loading={busy === 'disable'}
                variant='outline'
                onClick={() => void openDisable()}
              />
            ) : (
              <Button
                disabled={busy !== null}
                label={anyOn ? t`Use Instead` : t`Turn On`}
                loading={busy === 'email'}
                variant='outline'
                onClick={() => void openEmail()}
              />
            )
          }
        >
          {mode === 'email' ? (
            <CodeEntry
              extraAction={resendLink}
              label={t`Enter the 6-digit code we sent to ${email}`}
              onCancel={close}
              onSubmit={submitEmail}
            />
          ) : mode === 'disable' && emailOn ? (
            <CodeEntry
              extraAction={resendLink}
              label={t`Enter the 6-digit code we sent to ${email} to turn it off`}
              onCancel={close}
              onSubmit={submitDisable}
            />
          ) : null}
        </MethodCard>

        <MethodCard
          badge={smsOn ? onBadge : null}
          description={t`Send a code to your mobile number`}
          icon='lucide:message-square'
          title={t`SMS`}
          action={
            !canAct ? null : smsOn ? (
              <Button
                color='red'
                disabled={busy !== null}
                label={t`Turn Off`}
                loading={busy === 'disable'}
                variant='outline'
                onClick={() => void openDisable()}
              />
            ) : (
              <Button
                disabled={busy !== null}
                label={anyOn ? t`Use Instead` : t`Turn On`}
                loading={busy === 'sms'}
                variant='outline'
                onClick={() => void openSms()}
              />
            )
          }
        >
          {mode === 'sms' ? (
            <CodeEntry
              extraAction={resendSms}
              label={t`Enter the 6-digit code we texted to ${smsTo}`}
              onCancel={close}
              onSubmit={submitSms}
            />
          ) : mode === 'disable' && smsOn ? (
            <CodeEntry
              extraAction={resendSms}
              label={t`Enter the 6-digit code we texted to ${smsTo} to turn it off`}
              onCancel={close}
              onSubmit={submitDisable}
            />
          ) : null}
        </MethodCard>
      </div>
    </div>
  )
}

TwoFactorAuthentication.displayName = 'TwoFactorAuthentication'
export default TwoFactorAuthentication
