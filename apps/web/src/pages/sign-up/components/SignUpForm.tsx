import type { NavigateOptions } from '@tanstack/react-router'
import { useMsal } from '@azure/msal-react'
import { Trans, useLingui } from '@lingui/react/macro'
import { useGoogleLogin } from '@react-oauth/google'
import { useNavigate } from '@tanstack/react-router'
import { useState } from 'react'
import { apiRouter } from '@/api/apiRouter'
import { setSocialProof } from '@/api/v6/socialProof'
import Alert from '@/components/base/Alert'
import Button from '@/components/base/button/Button'
import GoogleButton from '@/components/base/button/GoogleButton'
import MicrosoftButton from '@/components/base/button/MicrosoftButton'
import Divider from '@/components/base/Divider'
import IconIllustrated from '@/components/base/icon/IconIllustrated'
import InputText from '@/components/base/inputs/InputText'
import Title from '@/components/base/Title'
import showToast from '@/components/base/toast/showToast'
import LegalLink from '@/layouts/auth/components/LegalLink'
import authUserStore from '@/stores/authUserStore'
import { isValidEmail } from '@/utils/isValidEmail'
import { PRIVACY_URL, TERMS_URL } from '@/utils/legalLinks'
import { resolveAuthPath, useIsWhiteLabel } from '@/utils/whiteLabel'

const errorMessage = (error: unknown) => {
  if (error instanceof Error) return error.message
  if (
    typeof error === 'object' &&
    error !== null &&
    'message' in error &&
    typeof error.message === 'string'
  ) {
    return error.message
  }
  return ''
}

interface Props {
  email: string
  setEmail: (value: string) => void
  onChangeView: () => void // OTP view switcher (only for email)
}

const SignUpForm = ({ email, setEmail, onChangeView }: Props) => {
  const { t } = useLingui()
  const navigate = useNavigate()
  const isWhiteLabel = useIsWhiteLabel()
  const { instance: msalInstance } = useMsal()

  const { resetSignUpUserData, setSignUpUserData } = authUserStore()

  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [tenantEmail, setTenantEmail] = useState<string | null>(null)

  const clearError = () => {
    setError(null)
    setTenantEmail(null)
  }

  const showTenantExists = (existingEmail: string) => {
    setTenantEmail(existingEmail)
    setError(
      t`An account with this email already exists. Use a different email, or sign in instead.`,
    )
  }

  const continueToSignIn = () => {
    if (!tenantEmail) return
    navigate({
      search: { email: tenantEmail } as any,
      to: resolveAuthPath('/sign-in', isWhiteLabel) as NavigateOptions['to'],
    })
  }

  const handleEmailSendOtp = async () => {
    try {
      clearError()
      const cleanEmail = email.trim()
      if (!cleanEmail) {
        setError(t`Enter your email address.`)
        return
      }
      if (!isValidEmail(cleanEmail)) {
        setError(t`Enter a valid email address, like name@company.com.`)
        return
      }

      // reset prior signup context (optional but clean)
      resetSignUpUserData()

      // write to store
      setSignUpUserData({
        email: cleanEmail,
        firstName: '',
        lastName: '',
        licenseType: '3',
        loginType: 'EZOFIS',
        organisation: '',
        password: '',
      })

      setLoading(true)
      const { error, status } = await apiRouter.sendMailOTP({
        email: cleanEmail,
        requiredOTP: true,
      })

      if (status === 409) {
        showTenantExists(cleanEmail)
        return
      }
      if (error) {
        setError(error)
        return
      }
      if (status && status >= 400) {
        setError(t`We couldn't send the code. Try again.`)
        return
      }
      showToast({ message: t`Code sent to your email`, variant: 'default' })

      onChangeView() // show OTP screen only for email signup
    } catch (e: unknown) {
      setError(errorMessage(e) || t`We couldn't send the code. Try again.`)
    } finally {
      setLoading(false)
    }
  }

  // ✅ Google signup: no OTP view
  const googleLogin = useGoogleLogin({
    scope: 'openid profile email',
    onError: () =>
      setError(
        "We couldn't create your account with Google. Please try again.",
      ),
    onSuccess: async (tokenResponse) => {
      try {
        clearError()
        setLoading(true)

        const res = await fetch(
          'https://www.googleapis.com/oauth2/v3/userinfo',
          {
            headers: { Authorization: `Bearer ${tokenResponse.access_token}` },
          },
        )
        const profile = await res.json()
        setSocialProof({
          accessToken: tokenResponse.access_token,
          email: String(profile.email || ''),
          provider: 'google',
        })

        const gEmail: string = profile.email
        const fullName: string = profile.name ?? ''
        const givenName: string = profile.given_name ?? ''
        const familyName: string = profile.family_name ?? ''

        if (!gEmail) throw new Error('No email returned from Google')

        // derive names smartly (future-proof)
        const firstName = givenName || fullName.split(' ')[0] || ''
        const lastName =
          familyName || fullName.split(' ').slice(1).join(' ') || ''

        resetSignUpUserData()
        setSignUpUserData({
          email: gEmail,
          firstName,
          lastName,
          licenseType: '3',
          loginType: 'GOOGLE',
          organisation: '',
          password: '',
        })

        // OPTIONAL: call sendMailOTP with requiredOTP false (you asked for it earlier)
        const { error: otpError, status: otpStatus } =
          await apiRouter.sendMailOTP({ email: gEmail, requiredOTP: false })

        if (otpStatus === 409) {
          showTenantExists(gEmail)
          return
        }
        if (otpError) {
          setError(otpError)
          return
        }

        // skip verify screen
        navigate({
          to: resolveAuthPath(
            '/account-creation',
            isWhiteLabel,
          ) as NavigateOptions['to'],
        })
      } catch (e: unknown) {
        setError(errorMessage(e) || 'Google sign-up failed')
      } finally {
        setLoading(false)
      }
    },
  })

  const handleGoogleSignUp = () => googleLogin()

  // ✅ Microsoft signup: no OTP view
  const handleMicrosoftSignUp = async () => {
    try {
      clearError()
      setLoading(true)

      const loginResponse = await msalInstance.loginPopup({
        loginHint: email || undefined,
        scopes: ['user.read'],
      })
      setSocialProof({
        accessToken: loginResponse.accessToken,
        email: String(loginResponse.account?.username || ''),
        idToken: loginResponse.idToken,
        provider: 'microsoft',
      })

      const account = loginResponse.account
      const msEmail = account?.username || ''
      const displayName = account?.name || ''

      if (!msEmail) throw new Error('No email returned from Microsoft')

      const firstName = displayName.split(' ')[0] || ''
      const lastName = displayName.split(' ').slice(1).join(' ') || ''

      resetSignUpUserData()
      setSignUpUserData({
        email: msEmail,
        firstName,
        lastName,
        licenseType: '3',
        loginType: 'MICROSOFT',
        organisation: '',
        password: '',
      })

      // OPTIONAL: call sendMailOTP with requiredOTP false
      const { error: otpError, status: otpStatus } =
        await apiRouter.sendMailOTP({ email: msEmail, requiredOTP: false })

      if (otpStatus === 409) {
        showTenantExists(msEmail)
        return
      }
      if (otpError) {
        setError(otpError)
        return
      }

      navigate({ to: '/account-creation' })
    } catch (e: unknown) {
      console.error(e)
      const errorMsg = errorMessage(e)
      if (
        errorMsg.includes('user_cancelled') ||
        errorMsg.includes('User cancelled the flow')
      ) {
        setError(
          "We couldn't create your account with Microsoft. Please try again.",
        )
      } else {
        setError(errorMsg || 'Microsoft sign-up failed')
      }
    } finally {
      setLoading(false)
    }
  }

  // Layout and type follow the sign-up design (ezofis-signup-flow.html): 420px column, 20/600 title, 13px body,
  // 32px buttons, 36px email field, and its spacing between blocks.
  return (
    <div className='su-form mx-auto flex w-full max-w-105 flex-col'>
      <IconIllustrated className='mb-5.5' icon='tabler:user-plus' />
      <Title
        className='mb-6 text-center'
        description={t`Everything you set up stays when you upgrade.`}
        descriptionClassName='mt-1.5 text-13/5 text-gray-11'
        level={1}
        title={t`Start your free 7-day trial`}
      />

      <div className='flex flex-col gap-3'>
        <GoogleButton
          className='h-8 text-13 font-medium'
          onClick={handleGoogleSignUp}
        />
        <MicrosoftButton
          className='h-8 text-13 font-medium'
          onClick={handleMicrosoftSignUp}
        />
      </div>

      <Divider className='my-5' label='Or' />

      <InputText
        label='Email'
        placeholder={`${isWhiteLabel ? 'hello@example.com' : 'hello@ezofis.com'}`}
        value={email}
        autoFocus
        classNames={{
          input: 'h-9 text-13 font-medium',
          label: 'mb-2 text-13 font-medium',
        }}
        onChange={(v) => {
          setEmail(v)
          clearError()
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') handleEmailSendOtp()
        }}
      />

      <Button
        className='mt-6 h-8 w-full justify-center text-13 font-medium'
        label='Continue'
        loading={loading}
        onClick={handleEmailSendOtp}
      />

      {error && (
        <Alert
          className='mt-3'
          variant='primary'
          text={
            tenantEmail ? (
              <Trans>
                An account with this email already exists. Use a different
                email, or{' '}
                <button
                  className='font-semibold underline underline-offset-2 transition-opacity hover:opacity-80 active:opacity-70'
                  type='button'
                  onClick={continueToSignIn}
                >
                  sign in instead
                </button>
                .
              </Trans>
            ) : (
              error
            )
          }
        />
      )}

      {!isWhiteLabel && (
        <p className='mt-5 text-center text-13/5 text-balance text-gray-10'>
          <Trans>
            By continuing, you agree to our
            <br />
            <LegalLink className='whitespace-nowrap' href={TERMS_URL}>
              Terms and Conditions
            </LegalLink>{' '}
            and{' '}
            <LegalLink className='whitespace-nowrap' href={PRIVACY_URL}>
              Privacy Policy
            </LegalLink>
            .
          </Trans>
        </p>
      )}
    </div>
  )
}

SignUpForm.displayName = 'SignUpForm'
export default SignUpForm
