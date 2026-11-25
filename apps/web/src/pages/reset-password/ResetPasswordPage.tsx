import type { NavigateOptions } from '@tanstack/react-router'
import { Trans, useLingui } from '@lingui/react/macro'
import { useNavigate } from '@tanstack/react-router'
import { useEffect, useMemo, useState } from 'react'
import { apiRouter } from '@/api/apiRouter'
import Alert from '@/components/base/Alert'
import Button from '@/components/base/button/Button'
import IconIllustrated from '@/components/base/icon/IconIllustrated'
import InputCheckbox from '@/components/base/inputs/InputCheckbox'
import InputText from '@/components/base/inputs/InputText'
import InputPassword from '@/components/base/inputs/password/InputPassword'
import Title from '@/components/base/Title'
import showToast from '@/components/base/toast/showToast'
// import HeroText from '@/components/common/HeroText'
import LegalLink from '@/layouts/auth/components/LegalLink'
import PasswordRequirements, {
  requirementsConfig,
} from '@/layouts/auth/components/PasswordRequirements'
import useSetupStore from '@/pages/dashboard/workflows/accounts-payable/stores/useSetupStore'
import authUserStore from '@/stores/authUserStore'
import { PRIVACY_URL, TERMS_URL } from '@/utils/legalLinks'
import { resolveAuthPath, useIsWhiteLabel } from '@/utils/whiteLabel'

const ResetPasswordPage = () => {
  const { t } = useLingui()
  const navigate = useNavigate()
  const isWhiteLabel = useIsWhiteLabel()
  // The terms are EZOFIS's own pages, so white-label sign-up doesn't show them.
  const requiresConsent = !isWhiteLabel
  const { signUpUserData, setSignUpUserData } = authUserStore()
  const accountEmail = signUpUserData.email

  const loginType = String(signUpUserData.loginType || 'EZOFIS').toUpperCase()
  const isSocial = useMemo(
    () => loginType === 'GOOGLE' || loginType === 'MICROSOFT',
    [loginType],
  )

  const [firstName, setFirstName] = useState(signUpUserData.firstName || '')
  const [lastName, setLastName] = useState(signUpUserData.lastName || '')
  const [organisation, setOrganisation] = useState(
    signUpUserData.organisation || '',
  )
  const [password, setPassword] = useState(signUpUserData.password || '')
  const [confirmPassword, setConfirmPassword] = useState('')

  const [acceptedTerms, setAcceptedTerms] = useState(false)
  const [consentError, setConsentError] = useState<string | undefined>()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // The sign-up details only live in memory, so a refresh loses the email. Start
  // again now instead of letting people fill in everything and fail at the end.
  useEffect(() => {
    if (accountEmail) return
    navigate({
      replace: true,
      to: resolveAuthPath('/sign-up', isWhiteLabel) as NavigateOptions['to'],
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // keep store in sync as the user types (operational excellence: single source of truth)
  useEffect(() => {
    setSignUpUserData({
      firstName,
      lastName,
      licenseType: '3',
      loginType,
      organisation,
      password: isSocial ? '' : password,
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [firstName, lastName, organisation, password, isSocial, loginType])

  const validateForm = (): string | null => {
    if (!signUpUserData.email) {
      return "We couldn't find your email address. Please start the sign-up process again."
    }
    if (!firstName.trim()) return 'Please enter your first name.'
    if (!lastName.trim()) return 'Please enter your last name.'
    if (!organisation.trim()) return t`Enter your company name.`

    if (!isSocial) {
      if (!password) return 'Please enter a password.'

      const unmetRequirement = requirementsConfig.find(
        (req) => !req.regex.test(password),
      )
      if (unmetRequirement) {
        return "Your password doesn't meet the requirements. Please check the password requirements and try again."
      }

      if (password !== confirmPassword) {
        return "The passwords don't match. Please try again."
      }
    }
    return null
  }

  const handleSignUp = async () => {
    try {
      setError(null)

      const validationError = validateForm()
      if (validationError) {
        setError(validationError)
        return
      }

      // Fields first, then consent: one problem at a time.
      if (requiresConsent && !acceptedTerms) {
        setConsentError(
          t`Agree to the Terms and Conditions and Privacy Policy to create your account.`,
        )
        return
      }

      const email = signUpUserData.email
      setLoading(true)

      // final canonical payload (exactly like your example)
      const payload = {
        email,
        firstName: firstName.trim(),
        lastName: lastName.trim(),
        licenseType: 3,
        loginType, // "GOOGLE" | "MICROSOFT" | "NORMAL"
        organisation: organisation.trim(),
        password: isSocial ? '' : password,
      }

      // We use apiRouter here to register the new user account
      const { data, status, tenantId } = await apiRouter.signUp(payload)

      if (status === 200 || status === 201 || data === 'Success') {
        // Sign in to the tenant that was just created. The email may also belong to other tenants, so the
        // login must not look the tenants up and pick one.
        if (!tenantId) {
          setError(
            t`Your account was created, but we couldn't find its workspace. Sign in to continue.`,
          )
          setLoading(false)
          return
        }

        if (isSocial) {
          // social login with email to get the token
          const socialPayload = {
            email,
            loggedFrom: 'WEB',
            loginType,
          }
          const loginRes = await apiRouter.socialLogin(socialPayload, tenantId)
          if (loginRes.error) {
            setError(loginRes.error)
            setLoading(false)
            return
          }
        } else {
          // password login
          const loginRes = await apiRouter.login(
            {
              email,
              password,
            },
            tenantId,
          )
          if (loginRes.error) {
            setError(loginRes.error)
            setLoading(false)
            return
          }
        }

        // fetch the user session details in both cases to populate user picture/name
        await apiRouter.userSession()

        const {
          setisApSetUpCompleted,
          setIsSetupStarted,
          setRestrictNavigationUntilApSetup,
        } = useSetupStore.getState()
        setRestrictNavigationUntilApSetup(true)
        setisApSetUpCompleted(false)
        setIsSetupStarted(true)

        const identity = authUserStore.getState().identity
        const token = identity?.token || identity?.accessToken || 'token'

        showToast({
          message: 'Account Setup Completed Successfully',
          variant: 'success',
        })
        setLoading(false)
        navigate({ params: { token }, to: '/on-boarding/$token' })
      } else {
        setError(
          isWhiteLabel
            ? t`We couldn't finish setting up your account. Contact support.`
            : t`We couldn't finish setting up your account. Contact the EZOFIS team.`,
        )
        setLoading(false)
      }

      console.log(data)
    } catch (err: unknown) {
      console.error(err)
      setError(
        t`We couldn't finish setting up your account. Contact the EZOFIS team.`,
      )
      setLoading(false)
    }
  }

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    handleSignUp()
  }

  return (
    <form className='flex flex-col gap-6' onSubmit={handleSubmit}>
      <IconIllustrated icon='lucide:user-check' />
      <Title
        className='text-center'
        level={1}
        title={t`Complete setup`}
        description={
          accountEmail
            ? t`Almost done. This creates your account for ${accountEmail}.`
            : t`Tell us a little about you to activate your workspace.`
        }
      />

      <div className='space-y-4'>
        <div className='grid grid-cols-2 gap-4'>
          <InputText
            label='First name'
            value={firstName}
            required
            onChange={(v) => {
              setFirstName(v)
              setError(null)
            }}
          />

          <InputText
            label='Last name'
            value={lastName}
            required
            onChange={(v) => {
              setLastName(v)
              setError(null)
            }}
          />
        </div>

        <InputText
          label={t`Company name`}
          value={organisation}
          required
          onChange={(v) => {
            setOrganisation(v)
            setError(null)
          }}
        />

        {!isSocial && (
          <>
            <InputPassword
              label='Password'
              value={password}
              required
              onChange={(v) => {
                setPassword(v)
                setError(null)
              }}
            />
            <PasswordRequirements password={password} />
            <InputPassword
              label='Confirm password'
              value={confirmPassword}
              required
              onChange={(v) => {
                setConfirmPassword(v)
                setError(null)
              }}
            />
          </>
        )}

        {requiresConsent && (
          <div className='space-y-2'>
            <InputCheckbox
              checked={acceptedTerms}
              error={consentError}
              label={
                <Trans>
                  I agree to the{' '}
                  <LegalLink href={TERMS_URL}>Terms and Conditions</LegalLink>{' '}
                  and <LegalLink href={PRIVACY_URL}>Privacy Policy</LegalLink>.
                </Trans>
              }
              onChange={(checked) => {
                setAcceptedTerms(checked)
                if (checked) setConsentError(undefined)
              }}
            />
            {/* InputCheckbox only uses `error` for its red border, so the message is shown here. */}
            {consentError && (
              <p className='text-13 text-red-9' role='alert'>
                {consentError}
              </p>
            )}
          </div>
        )}
      </div>

      {error && <Alert text={error} variant='primary' />}

      <Button
        className='w-full justify-center'
        label={t`Create account`}
        loading={loading}
        type='submit'
      />
    </form>
  )
}

ResetPasswordPage.displayName = 'Reset' + 'PasswordPage'
export default ResetPasswordPage
