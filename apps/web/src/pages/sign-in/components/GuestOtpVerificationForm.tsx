import { Trans, useLingui } from '@lingui/react/macro'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { useEffect, useMemo, useRef, useState } from 'react'
import authApiV6, { sendShareOtp, verifyShareOtp } from '@/api/v6/auth'
import {
  getSignRequestInvitePreview,
  sendSignRequestOtp,
  verifySignRequestOtp,
} from '@/api/v6/folder/signRequest'
import Alert from '@/components/base/Alert'
import Button from '@/components/base/button/Button'
import IconIllustrated from '@/components/base/icon/IconIllustrated'
import InputPin from '@/components/base/inputs/InputPin'
import Title from '@/components/base/Title'
import showToast from '@/components/base/toast/showToast'
import useResendTimer from '@/layouts/auth/hooks/useResendTimer'
import authUserStore from '@/stores/authUserStore'
import { setToLocalStorage } from '@/utils/local-storage'
import { redirectAfterLogin } from '../utils/redirectAfterLogin'

interface Props {
  email?: string
  inviteToken?: string
  shareToken?: string
}

const GuestOtpVerificationForm = ({
  email: initialEmail = '',
  inviteToken = '',
  shareToken = '',
}: Props) => {
  const { t } = useLingui()
  const navigate = useNavigate()
  const search: any = useSearch({ strict: false })
  const redirectTo =
    typeof search?.redirect === 'string'
      ? search.redirect
      : typeof search?.redirectTo === 'string'
        ? search.redirectTo
        : null

  const mode = inviteToken ? 'sign-request' : 'share'
  const activeToken = inviteToken || shareToken

  const [loading, setLoading] = useState(true)
  const [sendingCode, setSendingCode] = useState(false)
  const [verifying, setVerifying] = useState(false)
  const [codeSent, setCodeSent] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [otpCode, setOtpCode] = useState('')

  const [resolvedEmail, setResolvedEmail] = useState(initialEmail.trim())
  const [tenantId, setTenantId] = useState<string | undefined>()
  const [sharePreviewData, setSharePreviewData] = useState<any>(null)

  // The code is sent once by itself as soon as the invite is read, so the page opens straight on the code entry.
  const autoSent = useRef(false)

  const { elapsed, resendLabel, resetTimer } = useResendTimer(
    t`Didn't receive the code? Resend`,
  )

  const targetEmail = useMemo(
    () => (initialEmail.trim() || resolvedEmail.trim()).toLowerCase(),
    [initialEmail, resolvedEmail],
  )

  useEffect(() => {
    let mounted = true

    const fetchPreview = async () => {
      setLoading(true)
      setError(null)

      if (!activeToken) {
        setError(t`Missing invitation or share token.`)
        setLoading(false)
        return
      }

      if (mode === 'share') {
        const res = await authApiV6.getSharePreview(shareToken)
        if (!mounted) return
        if (res.error || !res.data) {
          setError(res.error || t`Share link not found or expired.`)
          setLoading(false)
          return
        }

        const preview = res.data
        setSharePreviewData(preview)
        setTenantId(preview.sourceTenantId)
        if (preview.recipientEmail && !resolvedEmail) {
          setResolvedEmail(preview.recipientEmail)
        }
      } else {
        const res = await getSignRequestInvitePreview(inviteToken)
        if (!mounted) return
        if (res.error || !res.data) {
          setError(res.error || t`Sign invite not found or expired.`)
          setLoading(false)
          return
        }

        const preview = res.data
        setTenantId(preview.tenantId)
        if (preview.recipientEmail && !resolvedEmail) {
          setResolvedEmail(preview.recipientEmail)
        }
      }

      setLoading(false)
    }

    void fetchPreview()

    return () => {
      mounted = false
    }
  }, [activeToken, inviteToken, mode, shareToken, t])

  const handleSendOtp = async (isAutomatic = false) => {
    if (!targetEmail) {
      setError(t`Recipient email is required to request a verification code.`)
      return
    }

    setSendingCode(true)
    setError(null)

    try {
      if (mode === 'share') {
        const res = await sendShareOtp({
          email: targetEmail,
          shareToken,
          tenantId,
        })
        if (res.error) {
          setError(res.error)
          return
        }
      } else {
        const res = await sendSignRequestOtp({
          email: targetEmail,
          inviteToken,
          tenantId,
        })
        if (res.error) {
          setError(res.error)
          return
        }
      }

      setCodeSent(true)
      resetTimer()
      // The first send is explained on the page itself; only a resend needs a toast.
      if (!isAutomatic) {
        showToast({
          message: t`A 6-digit verification code has been sent to ${targetEmail}.`,
          variant: 'success',
        })
      }
    } finally {
      setSendingCode(false)
    }
  }

  useEffect(() => {
    if (loading || error || autoSent.current || !targetEmail) return
    autoSent.current = true
    void handleSendOtp(true)
    // Once per page: a failed send shows its error and the button to try again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, error, targetEmail])

  // `code` is passed by the pin input once all 6 digits are in, so the page
  // verifies by itself; the button stays for a code typed another way.
  const handleVerifyOtp = async (code: string = otpCode) => {
    if (verifying) return
    const trimmedOtp = code.trim()
    if (!trimmedOtp || trimmedOtp.length < 6) {
      setError(t`Please enter the complete 6-digit verification code.`)
      return
    }

    setVerifying(true)
    setError(null)

    try {
      let authResponse: { data: any; error: string }

      if (mode === 'share') {
        authResponse = await verifyShareOtp({
          email: targetEmail,
          otp: trimmedOtp,
          shareToken,
          tenantId,
        })
      } else {
        authResponse = await verifySignRequestOtp({
          email: targetEmail,
          inviteToken,
          otp: trimmedOtp,
          tenantId,
        })
      }

      if (authResponse.error || !authResponse.data) {
        setError(authResponse.error || t`Invalid or expired verification code.`)
        return
      }

      const authData = authResponse.data
      const resolvedTenant =
        tenantId || authData.tenantId || authData.sourceTenantId || ''

      const identity = {
        accessToken: authData.accessToken,
        expiresIn: authData.expiresIn,
        tenantId: resolvedTenant,
        tokenType: authData.tokenType || 'Bearer',
        userId: authData.userId,
      }

      setToLocalStorage(identity, 'identity')
      if (resolvedTenant) {
        setToLocalStorage(String(resolvedTenant), 'tenantId', 'STRING')
      }

      authUserStore.getState().setIdentity(identity)
      authUserStore.getState().setSession({
        email: targetEmail,
        firstName: '',
        id: String(authData.userId || ''),
        tenantId: String(resolvedTenant || ''),
      })

      if (mode === 'share' && sharePreviewData) {
        authUserStore.getState().setShareContext({
          action: sharePreviewData.action,
          permission: sharePreviewData.permission,
          resourceType: sharePreviewData.resourceType,
          shareToken: sharePreviewData.shareToken || shareToken,
          sourceItemId: sharePreviewData.sourceItemId,
          sourceReportId: sharePreviewData.sourceReportId,
          sourceRepositoryId: sharePreviewData.sourceRepositoryId,
          sourceTenantId: sharePreviewData.sourceTenantId || resolvedTenant,
          workflowInstanceId: sharePreviewData.workflowInstanceId,
        })

        await redirectAfterLogin({ navigate, redirectTo })
      } else if (mode === 'sign-request') {
        const target = redirectTo || `/sign-request/${inviteToken}`
        await navigate({ replace: true, to: target })
      }
    } finally {
      setVerifying(false)
    }
  }

  return (
    <div className='flex flex-col items-stretch'>
      <div className='mb-6 flex flex-col items-center text-center'>
        <IconIllustrated icon='lucide:shield-check' />
        <Title
          className='mt-3 text-center'
          level={2}
          title={t`Verification Code`}
          description={
            targetEmail && !codeSent && !error ? (
              <Trans>
                Sending a 6-digit code to{' '}
                <strong className='font-semibold text-gray-13'>
                  {targetEmail}
                </strong>
                …
              </Trans>
            ) : targetEmail && codeSent ? (
              <Trans>
                Enter the 6-digit code sent to{' '}
                <strong className='font-semibold text-gray-13'>
                  {targetEmail}
                </strong>
                .
              </Trans>
            ) : targetEmail ? (
              <Trans>
                We couldn&apos;t send the code to{' '}
                <strong className='font-semibold text-gray-13'>
                  {targetEmail}
                </strong>
                .
              </Trans>
            ) : (
              t`Loading recipient email...`
            )
          }
        />
      </div>

      <div className='space-y-7'>
        {error && <Alert text={error} variant='red' />}

        <div className='space-y-7'>
          <div className='flex flex-col items-center text-center'>
            <InputPin
              disabled={verifying}
              length={6}
              placeholder='0'
              type='number'
              value={otpCode}
              autoFocus
              onChange={(val) => {
                const numericVal = val.replace(/\D/g, '')
                setOtpCode(numericVal)
                if (error) setError(null)
              }}
              onComplete={(val) => void handleVerifyOtp(val)}
            />
          </div>

          <div className='space-y-4'>
            <Button
              className='w-full justify-center'
              disabled={otpCode.trim().length !== 6 || verifying}
              label={t`Verify & Continue`}
              loading={verifying}
              size='lg'
              onClick={() => void handleVerifyOtp()}
            />

            {codeSent ? (
              <Button
                className='w-full justify-center underline'
                color='gray'
                disabled={elapsed !== 0 || sendingCode || verifying}
                label={resendLabel}
                loading={sendingCode}
                size='sm'
                variant='ghost'
                onClick={() => void handleSendOtp()}
              />
            ) : (
              !sendingCode &&
              !loading &&
              Boolean(targetEmail) && (
                <Button
                  className='w-full justify-center'
                  color='gray'
                  label={t`Send Verification Code`}
                  size='sm'
                  variant='outline'
                  onClick={() => void handleSendOtp()}
                />
              )
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

GuestOtpVerificationForm.displayName = 'GuestOtpVerificationForm'
export default GuestOtpVerificationForm
