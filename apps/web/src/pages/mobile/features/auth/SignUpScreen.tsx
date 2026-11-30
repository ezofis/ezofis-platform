import { useMsal } from '@azure/msal-react'
import { Trans, useLingui } from '@lingui/react/macro'
import { useGoogleLogin } from '@react-oauth/google'
import { Link, useNavigate } from '@tanstack/react-router'
import { type FormEvent, useState } from 'react'
import { apiRouter } from '@/api/apiRouter'
import { setSocialProof } from '@/api/v6/socialProof'
import showToast from '@/components/base/toast/showToast'
import LegalLink from '@/layouts/auth/components/LegalLink'
import authUserStore from '@/stores/authUserStore'
import { isValidEmail } from '@/utils/isValidEmail'
import { PRIVACY_URL, TERMS_URL } from '@/utils/legalLinks'
import { useIsWhiteLabel } from '@/utils/whiteLabel'
import { AppButton } from '../../components/primitives/AppButton'
import { AppInput } from '../../components/primitives/AppInput'
import { Icon } from '../../components/primitives/Icon'
import {
  AuthHeroShell,
  AuthUserAvatar,
  GoogleMark,
  MicrosoftMark,
} from './AuthHeroShell'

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

type SignUpScreenProps = {
  email: string
  onContinueEmail: () => void
  setEmail: (value: string) => void
}

export function SignUpScreen({
  email,
  setEmail,
  onContinueEmail,
}: SignUpScreenProps) {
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

      resetSignUpUserData()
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
      const { error: apiError, status } = await apiRouter.sendMailOTP({
        email: cleanEmail,
        requiredOTP: true,
      })

      if (status === 409) {
        showTenantExists(cleanEmail)
        return
      }
      if (apiError) {
        setError(apiError)
        return
      }
      if (status && status >= 400) {
        setError(t`We couldn't send the code. Try again.`)
        return
      }

      showToast({ message: t`Code sent to your email`, variant: 'default' })
      onContinueEmail()
    } catch (e: unknown) {
      setError(errorMessage(e) || t`We couldn't send the code. Try again.`)
    } finally {
      setLoading(false)
    }
  }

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

        void navigate({ to: '/account-creation' })
      } catch (e: unknown) {
        setError(errorMessage(e) || 'Google sign-up failed')
      } finally {
        setLoading(false)
      }
    },
  })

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

      void navigate({ to: '/account-creation' })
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

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault()
    void handleEmailSendOtp()
  }

  return (
    <AuthHeroShell>
      <form className='flex flex-col' noValidate onSubmit={handleSubmit}>
        <AuthUserAvatar />
        <h2 className='text-center text-16 font-semibold text-text-primary'>
          {t`Start your free 14-day trial`}
        </h2>
        <p className='mt-1.5 text-center text-12 text-text-muted'>
          {t`Everything you set up stays when you upgrade.`}
        </p>

        <div className='mt-5 grid grid-cols-2 gap-2.5'>
          <AppButton
            className='min-h-11 gap-2 text-12'
            disabled={loading}
            leadingIcon={<GoogleMark />}
            type='button'
            variant='outline'
            onClick={() => googleLogin()}
          >
            Google
          </AppButton>
          <AppButton
            className='min-h-11 gap-2 text-12'
            disabled={loading}
            leadingIcon={<MicrosoftMark />}
            type='button'
            variant='outline'
            onClick={() => void handleMicrosoftSignUp()}
          >
            Microsoft
          </AppButton>
        </div>

        <div className='my-4 flex items-center gap-3'>
          <div className='h-px flex-1 bg-border-default' />
          <span className='text-12 font-medium text-text-muted'>Or</span>
          <div className='h-px flex-1 bg-border-default' />
        </div>

        <AppInput
          autoComplete='email'
          label='Email'
          leadingIcon={<Icon className='size-4' name='Mail' />}
          name='email'
          placeholder='hello@ezofis.com'
          type='email'
          value={email}
          onChange={(event) => {
            setEmail(event.target.value)
            clearError()
          }}
        />

        {error ? (
          <p className='mt-3 rounded-xl bg-red-2 px-3 py-2 text-12 text-error-main'>
            {tenantEmail ? (
              <Trans>
                An account with this email already exists. Use a different
                email, or{' '}
                <Link
                  className='font-semibold underline underline-offset-2 transition-opacity hover:opacity-80 active:opacity-70'
                  search={{ email: tenantEmail }}
                  to='/sign-in'
                >
                  sign in instead
                </Link>
                .
              </Trans>
            ) : (
              error
            )}
          </p>
        ) : null}

        <AppButton
          className='mt-4 min-h-12 text-14'
          loading={loading}
          type='submit'
          fullWidth
        >
          Continue
        </AppButton>

        {!isWhiteLabel ? (
          <p className='mt-3 text-center text-11 leading-4 text-balance text-text-muted'>
            <Trans>
              By continuing, you agree to our{' '}
              <LegalLink
                className='whitespace-nowrap text-accent-primary'
                href={TERMS_URL}
              >
                Terms and Conditions
              </LegalLink>{' '}
              and{' '}
              <LegalLink
                className='whitespace-nowrap text-accent-primary'
                href={PRIVACY_URL}
              >
                Privacy Policy
              </LegalLink>
              .
            </Trans>
          </p>
        ) : null}

        <p className='mt-5 text-center text-12 text-text-muted'>
          Already have an account?{' '}
          <Link
            className='font-semibold text-accent-primary transition-opacity hover:opacity-90'
            to='/sign-in'
          >
            Sign in
          </Link>
        </p>
      </form>
    </AuthHeroShell>
  )
}
