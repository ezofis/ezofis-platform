import type { NavigateOptions } from '@tanstack/react-router'
import { Trans, useLingui } from '@lingui/react/macro'
import { useNavigate } from '@tanstack/react-router'
import { motion } from 'motion/react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { savePendingSignup } from '@/api/v6/pendingSignup'
import Alert from '@/components/base/Alert'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import IconIllustrated from '@/components/base/icon/IconIllustrated'
import InputCheckbox from '@/components/base/inputs/InputCheckbox'
import InputText from '@/components/base/inputs/InputText'
import InputPassword from '@/components/base/inputs/password/InputPassword'
import Title from '@/components/base/Title'
// import HeroText from '@/components/common/HeroText'
import LegalLink from '@/layouts/auth/components/LegalLink'
import PasswordRequirements, {
  requirementsConfig,
} from '@/layouts/auth/components/PasswordRequirements'
import SetupNav from '@/pages/on-boarding/components/SetupNav'
import onBoardingStore from '@/pages/on-boarding/stores/onBoardingStore'
import authUserStore from '@/stores/authUserStore'
import { companyFromEmail } from '@/utils/companyFromEmail'
import { PRIVACY_URL, TERMS_URL } from '@/utils/legalLinks'
import { resolveAuthPath, useIsWhiteLabel } from '@/utils/whiteLabel'

/** Sign-up step 2 (Account): name, company and password. Route /account-creation (white-label: /setup). */
const AccountCreationPage = () => {
  const { t } = useLingui()
  const navigate = useNavigate()
  const isWhiteLabel = useIsWhiteLabel()
  // The terms are EZOFIS's own pages, so white-label sign-up doesn't show them.
  const requiresConsent = !isWhiteLabel
  const { signUpUserData, setSignUpUserData } = authUserStore()
  const accountEmail = signUpUserData.email
  // Back from the questions: the page slides in from the left instead of the right.
  const [cameBack] = useState(() => Boolean(signUpUserData.firstName))

  const loginType = String(signUpUserData.loginType || 'EZOFIS').toUpperCase()
  const isSocial = useMemo(
    () => loginType === 'GOOGLE' || loginType === 'MICROSOFT',
    [loginType],
  )

  const [firstName, setFirstName] = useState(signUpUserData.firstName || '')
  const [lastName, setLastName] = useState(signUpUserData.lastName || '')
  const [organisation, setOrganisation] = useState(
    // A work email suggests the company (name@ezofis.com → Ezofis); Gmail etc. don't.
    signUpUserData.organisation || companyFromEmail(signUpUserData.email),
  )
  // Coming back from onboarding keeps what was typed.
  const [password, setPassword] = useState(signUpUserData.password || '')

  const acceptedTerms = onBoardingStore((s) => s.termsAccepted)
  const setAcceptedTerms = onBoardingStore((s) => s.setTermsAccepted)
  const [consentError, setConsentError] = useState<string | undefined>()
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  // The cursor starts in the first empty field (e.g. Company name after a Google sign-up fills the names).
  const firstNameRef = useRef<HTMLInputElement>(null)
  const lastNameRef = useRef<HTMLInputElement>(null)
  const organisationRef = useRef<HTMLInputElement>(null)
  const passwordRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const target = !firstName.trim()
      ? firstNameRef
      : !lastName.trim()
        ? lastNameRef
        : !organisation.trim()
          ? organisationRef
          : !isSocial && !password
            ? passwordRef
            : null
    target?.current?.focus()
    // Only when the page opens: later typing must not move the cursor.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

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

      // Only these details are saved now (no workspace yet), so signing in later resumes at Personalize. The
      // workspace and its databases are created at "Activate workspace", so Back can still change every detail.
      setSaving(true)
      const { error: saveError } = await savePendingSignup({
        email: String(signUpUserData.email),
        firstName: firstName.trim(),
        lastName: lastName.trim(),
        loginType,
        organisation: organisation.trim(),
        password: isSocial ? '' : password,
      })
      if (saveError) {
        setSaving(false)
        setError(saveError)
        return
      }
      navigate({ params: { token: 'new' }, to: '/on-boarding/$token' })
    } catch (err: unknown) {
      console.error(err)
      setSaving(false)
      setError(
        t`We couldn't finish setting up your account. Contact the EZOFIS team.`,
      )
    }
  }

  // Create account is clickable only once every required field is filled and the terms are accepted.
  const canSubmit = !validateForm() && (!requiresConsent || acceptedTerms)
  // A disabled button must say what it is waiting for.
  const missing =
    validateForm() ??
    (requiresConsent && !acceptedTerms
      ? t`Agree to the Terms and Conditions and Privacy Policy to create your account.`
      : null)

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    handleSignUp()
  }

  return (
    // Look follows the sign-up design (ezofis-signup-flow.html): 480px column, progress pill, 36px fields.
    <motion.form
      animate={{ opacity: 1, x: 0 }}
      className='mx-auto flex w-full max-w-120 flex-col gap-6'
      initial={{ opacity: 0, x: cameBack ? -32 : 32 }}
      transition={{ duration: 0.3, ease: [0.16, 1, 0.3, 1] }}
      onSubmit={handleSubmit}
    >
      <IconIllustrated icon='lucide:user-check' />
      <Title
        className='-mt-0.5 text-center'
        descriptionClassName='mt-1.5 text-13/5 text-gray-11'
        level={1}
        title={t`Complete setup`}
        description={
          accountEmail
            ? t`Almost done. This creates your account for ${accountEmail}.`
            : t`Tell us a little about you to activate your workspace.`
        }
      />

      <SetupNav
        active={1}
        provider={
          loginType === 'GOOGLE'
            ? 'Google'
            : loginType === 'MICROSOFT'
              ? 'Microsoft'
              : undefined
        }
      />

      {isSocial && (firstName || lastName) && (
        <div className='sf-prefill -mt-1.5'>
          <Icon className='size-3.5 shrink-0' name='lucide:check' />
          <span>
            {t`We filled in your details from ${loginType === 'GOOGLE' ? 'Google' : 'Microsoft'}. Just check and continue.`}
          </span>
        </div>
      )}

      <div className='space-y-4'>
        <div className='grid grid-cols-2 gap-4'>
          <InputText
            label='First name'
            placeholder='Jane'
            ref={firstNameRef}
            value={firstName}
            required
            onChange={(v) => {
              setFirstName(v)
              setError(null)
            }}
          />

          <InputText
            label='Last name'
            placeholder='Doe'
            ref={lastNameRef}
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
          placeholder='Acme Corporation'
          ref={organisationRef}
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
              ref={passwordRef}
              value={password}
              required
              onChange={(v) => {
                setPassword(v)
                setError(null)
              }}
            />
            <PasswordRequirements password={password} />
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
        disabled={!canSubmit}
        label={t`Create account`}
        loading={saving}
        suffixIcon='lucide:arrow-right'
        type='submit'
      />

      {!canSubmit && !error && (
        <p className='-mt-3 text-center text-12 text-gray-10'>{missing}</p>
      )}
    </motion.form>
  )
}

AccountCreationPage.displayName = 'AccountCreationPage'
export default AccountCreationPage
