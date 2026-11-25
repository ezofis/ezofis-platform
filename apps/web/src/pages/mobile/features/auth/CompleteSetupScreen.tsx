import { Trans, useLingui } from '@lingui/react/macro'
import { Link, useNavigate } from '@tanstack/react-router'
import { type FormEvent, useEffect, useMemo, useState } from 'react'
import { apiRouter } from '@/api/apiRouter'
import showToast from '@/components/base/toast/showToast'
import LegalLink from '@/layouts/auth/components/LegalLink'
import { requirementsConfig } from '@/layouts/auth/components/PasswordRequirements'
import useSetupStore from '@/pages/dashboard/workflows/accounts-payable/stores/useSetupStore'
import authUserStore from '@/stores/authUserStore'
import cn from '@/utils/cn'
import { PRIVACY_URL, TERMS_URL } from '@/utils/legalLinks'
import { useIsWhiteLabel } from '@/utils/whiteLabel'
import { AppButton } from '../../components/primitives/AppButton'
import { AppInput } from '../../components/primitives/AppInput'
import { Icon } from '../../components/primitives/Icon'
import { AuthHeroShell } from './AuthHeroShell'

export function CompleteSetupScreen() {
  const navigate = useNavigate()
  const { i18n, t } = useLingui()
  // The terms are EZOFIS's own pages, so white-label sign-up doesn't show them.
  const requiresConsent = !useIsWhiteLabel()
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
  const [showPassword, setShowPassword] = useState(false)
  const [acceptedTerms, setAcceptedTerms] = useState(false)
  const [consentError, setConsentError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // The sign-up details only live in memory, so a refresh loses the email. Start
  // again now instead of letting people fill in everything and fail at the end.
  useEffect(() => {
    if (accountEmail) return
    void navigate({ replace: true, to: '/sign-up' })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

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
    if (!signUpUserData.email)
      return "We couldn't find your email address. Please start the sign-up process again."
    if (!firstName.trim() || !lastName.trim() || !organisation.trim()) {
      return 'Please complete all required fields before continuing.'
    }

    if (!isSocial) {
      if (!password) return 'Please enter a password.'
      const unmet = requirementsConfig.find((req) => !req.regex.test(password))
      if (unmet) {
        return "Your password doesn't meet the requirements. Please check the password requirements and try again."
      }
      if (password !== confirmPassword)
        return "The passwords don't match. Please try again."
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

      const payload = {
        email,
        firstName: firstName.trim(),
        lastName: lastName.trim(),
        licenseType: 3,
        loginType,
        organisation: organisation.trim(),
        password: isSocial ? '' : password,
      }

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
          const loginRes = await apiRouter.socialLogin(
            {
              email,
              loggedFrom: 'WEB',
              loginType,
            },
            tenantId,
          )
          if (loginRes.error) {
            setError(loginRes.error)
            setLoading(false)
            return
          }
        } else {
          const loginRes = await apiRouter.login({ email, password }, tenantId)
          if (loginRes.error) {
            setError(loginRes.error)
            setLoading(false)
            return
          }
        }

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
          message: 'Account setup completed successfully',
          variant: 'success',
        })
        setLoading(false)
        void navigate({ params: { token }, to: '/on-boarding/$token' })
      } else {
        setError(
          t`We couldn't finish setting up your account. Contact the EZOFIS team.`,
        )
        setLoading(false)
      }
    } catch (err) {
      console.error(err)
      setError(
        t`We couldn't finish setting up your account. Contact the EZOFIS team.`,
      )
      setLoading(false)
    }
  }

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault()
    void handleSignUp()
  }

  return (
    <AuthHeroShell>
      <form className='flex flex-col' onSubmit={handleSubmit}>
        <div className='mx-auto mb-3 flex size-14 items-center justify-center rounded-full bg-accent-soft text-accent-primary'>
          <Icon className='size-7' name='UserCheck' />
        </div>
        <h2 className='text-center text-16 font-semibold text-text-primary'>
          Complete setup
        </h2>
        <p className='mt-1.5 text-center text-12 text-text-muted'>
          {accountEmail
            ? t`Almost done. This creates your account for ${accountEmail}.`
            : t`Tell us a little about you to activate your workspace.`}
        </p>

        <div className='mt-5 flex flex-col gap-3'>
          <AppInput
            autoComplete='given-name'
            label='First name'
            name='firstName'
            placeholder='Jane'
            value={firstName}
            onChange={(e) => {
              setFirstName(e.target.value)
              setError(null)
            }}
          />
          <AppInput
            autoComplete='family-name'
            label='Last name'
            name='lastName'
            placeholder='Doe'
            value={lastName}
            onChange={(e) => {
              setLastName(e.target.value)
              setError(null)
            }}
          />
          <AppInput
            autoComplete='organization'
            label={t`Company name`}
            name='organisation'
            placeholder='Acme Inc.'
            value={organisation}
            onChange={(e) => {
              setOrganisation(e.target.value)
              setError(null)
            }}
          />

          {!isSocial ? (
            <>
              <AppInput
                autoComplete='new-password'
                label='Password'
                name='password'
                placeholder='••••••••'
                type={showPassword ? 'text' : 'password'}
                value={password}
                trailing={
                  <button
                    className='inline-flex size-8 items-center justify-center rounded-lg text-text-muted'
                    type='button'
                    aria-label={
                      showPassword ? 'Hide password' : 'Show password'
                    }
                    onClick={() => setShowPassword((v) => !v)}
                  >
                    <Icon
                      className='size-4'
                      name={showPassword ? 'EyeOff' : 'Eye'}
                    />
                  </button>
                }
                onChange={(e) => {
                  setPassword(e.target.value)
                  setError(null)
                }}
              />

              <ul className='space-y-1.5 rounded-xl bg-surface-muted px-3 py-2.5'>
                {requirementsConfig.map((req) => {
                  const ok = req.regex.test(password)
                  return (
                    <li
                      key={req.id}
                      className={cn(
                        'flex items-center gap-1.5 text-11',
                        ok
                          ? 'font-medium text-success-main'
                          : 'text-text-muted',
                      )}
                    >
                      <Icon
                        className='size-3.5'
                        name={ok ? 'CircleCheck' : 'Circle'}
                      />
                      {i18n._(req.label)}
                    </li>
                  )
                })}
              </ul>

              <AppInput
                autoComplete='new-password'
                label='Confirm password'
                name='confirmPassword'
                placeholder='••••••••'
                type={showPassword ? 'text' : 'password'}
                value={confirmPassword}
                onChange={(e) => {
                  setConfirmPassword(e.target.value)
                  setError(null)
                }}
              />
            </>
          ) : null}

          {requiresConsent ? (
            <div>
              <label className='flex cursor-pointer items-start gap-2.5 text-12 leading-5 text-text-secondary'>
                <input
                  checked={acceptedTerms}
                  className='mt-0.5 size-4 shrink-0 cursor-pointer accent-accent-primary'
                  type='checkbox'
                  onChange={(e) => {
                    setAcceptedTerms(e.target.checked)
                    if (e.target.checked) setConsentError(null)
                  }}
                />
                <span>
                  <Trans>
                    I agree to the{' '}
                    <LegalLink className='text-accent-primary' href={TERMS_URL}>
                      Terms and Conditions
                    </LegalLink>{' '}
                    and{' '}
                    <LegalLink
                      className='text-accent-primary'
                      href={PRIVACY_URL}
                    >
                      Privacy Policy
                    </LegalLink>
                    .
                  </Trans>
                </span>
              </label>
              {consentError ? (
                <p className='mt-1.5 text-12 text-error-main' role='alert'>
                  {consentError}
                </p>
              ) : null}
            </div>
          ) : null}
        </div>

        {error ? (
          <p className='mt-3 rounded-xl bg-red-2 px-3 py-2 text-12 text-error-main'>
            {error}
          </p>
        ) : null}

        <AppButton
          className='mt-4 min-h-12 text-14'
          loading={loading}
          type='submit'
          fullWidth
        >
          {t`Create account`}
        </AppButton>

        <p className='mt-5 text-center text-12 text-text-muted'>
          {t`Changed your mind?`}{' '}
          <Link
            className='font-semibold text-accent-primary transition-opacity hover:opacity-90'
            to='/sign-up'
          >
            {t`Go back`}
          </Link>
        </p>
      </form>
    </AuthHeroShell>
  )
}
