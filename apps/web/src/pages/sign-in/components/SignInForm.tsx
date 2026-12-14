import type { NavigateOptions } from '@tanstack/react-router'
import { useMsal } from '@azure/msal-react'
import { useLingui } from '@lingui/react/macro'
import { useGoogleLogin } from '@react-oauth/google'
import { useNavigate } from '@tanstack/react-router'
import { useSearch } from '@tanstack/react-router'
import { motion } from 'motion/react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { TwoFactorChallenge } from '@/api/v6/auth'
import apiRouter from '@/api/apiRouter'
import {
  loginClassic,
  socialLoginClassic,
  toClassicMfaChallenge,
} from '@/api/v5/classicAuth'
import {
  type DirectoryLookupResult,
  lookupLoginDirectories,
  lookupSocialDirectories,
} from '@/api/v5/loginDirectories'
import authApiV6, { getTwoFactorChallenge } from '@/api/v6/auth'
import {
  type PendingSignupDetails,
  resumePendingSignup,
} from '@/api/v6/pendingSignup'
import { setSocialProof } from '@/api/v6/socialProof'
import Alert from '@/components/base/Alert'
import Badge from '@/components/base/Badge'
import Button from '@/components/base/button/Button'
import GoogleButton from '@/components/base/button/GoogleButton'
import MicrosoftButton from '@/components/base/button/MicrosoftButton'
import Divider from '@/components/base/Divider'
import Icon from '@/components/base/icon/Icon'
import IconIllustrated from '@/components/base/icon/IconIllustrated'
import InputCheckbox from '@/components/base/inputs/InputCheckbox'
import InputText from '@/components/base/inputs/InputText'
import InputPassword from '@/components/base/inputs/password/InputPassword'
import Title from '@/components/base/Title'
import showToast from '@/components/base/toast/showToast'
import AiBrandIcon from '@/components/common/AiBrandIcon'
import {
  enterClassic,
  isClassicGatewayEnabled,
  persistClassicIdentity,
} from '@/lib/classic-gateway'
import onBoardingStore, {
  FIRST_STEP,
} from '@/pages/on-boarding/stores/onBoardingStore'
import authUserStore from '@/stores/authUserStore'
import cn from '@/utils/cn'
import { setToLocalStorage } from '@/utils/local-storage'
import { resolveAuthPath, useIsWhiteLabel } from '@/utils/whiteLabel'
import { redirectAfterLogin } from '../utils/redirectAfterLogin'
import {
  getRequiredSignIn,
  isSameSignInEmail,
  type RequiredSignIn,
} from '../utils/requiredSignIn'
import ClassicTwoFactorStep, {
  type ClassicMfaSignIn,
} from './ClassicTwoFactorStep'
import TwoFactorSignInStep from './TwoFactorSignInStep'

export type SignedInIdentity = {
  accessToken: string
  email: string
  identity: Record<string, unknown>
  tenantId?: string
}

export type SignInBranding = {
  favicon?: string
  name: string
}

interface Props {
  branding?: SignInBranding
  persistIdentity?: boolean
  showForgotPassword?: boolean
  showSocial?: boolean
  socialProviders?: Array<'Google' | 'Microsoft'>
  tenantId?: string
  onChangeView: () => void
  onSignedIn?: (result: SignedInIdentity) => void | Promise<void>
}

const asIdentityRecord = (value: unknown) =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null

const extractAccessToken = (payload: unknown): string => {
  const record = asIdentityRecord(payload)
  if (!record) return ''
  const nested =
    asIdentityRecord(record.identity) ||
    asIdentityRecord(record.data) ||
    asIdentityRecord(record.result)
  const candidates = [
    record.accessToken,
    record.token,
    record.access_token,
    nested?.accessToken,
    nested?.token,
    nested?.access_token,
  ]
  return candidates.map((item) => String(item || '').trim()).find(Boolean) || ''
}

type SignInCredentials = { password: string } | { provider: string }

type TenantOption = {
  email: string
  id: number | string
  label: string
  /** Classic's reply when it waits for a code. */
  mfaReply?: unknown
  /** A sign-up for this email that was started but not activated yet. Choosing it resumes that sign-up. */
  pendingSignup?: PendingSignupDetails
  product?: 'v5' | 'v6'
  readyIdentity?: unknown
  value: number | string
}

const PENDING_SIGNUP_OPTION_ID = 'pending-signup'

const SignInForm = ({
  branding,
  persistIdentity = true,
  showForgotPassword,
  showSocial = true,
  socialProviders,
  tenantId: brandingTenantId,
  onChangeView,
  onSignedIn,
}: Props) => {
  const { t } = useLingui()
  const navigate = useNavigate()
  const isWhiteLabel = useIsWhiteLabel()
  const { instance: msalInstance } = useMsal()
  console.log(onChangeView)
  const search: any = useSearch({ strict: false })
  const shareToken = search?.shareToken
  const mailid = search?.email || search?.mailid || search?.mailId || ''
  const redirectTo =
    typeof search?.redirect === 'string'
      ? search.redirect
      : typeof search?.redirectTo === 'string'
        ? search.redirectTo
        : null

  // === form / ui state ===
  const [email, setEmail] = useState(mailid)
  const [password, setPassword] = useState('')
  const [rememberMe, setRememberMe] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [shareTenantId, setShareTenantId] = useState<string | null>(null)

  useEffect(() => {
    if (shareToken) {
      authApiV6.getSharePreview(shareToken).then((res) => {
        if (res.data) {
          if (res.data.sourceTenantId) {
            setShareTenantId(res.data.sourceTenantId)
          }
          authUserStore.getState().setShareContext({
            action: res.data.action,
            permission: res.data.permission,
            shareToken: res.data.shareToken || shareToken,
            sourceItemId: res.data.sourceItemId,
            sourceRepositoryId: res.data.sourceRepositoryId,
            sourceTenantId: res.data.sourceTenantId,
            workflowInstanceId: res.data.workflowInstanceId,
          })
        }
      })
    }
  }, [shareToken])

  // === flow control (mirrors Vue logic) ===
  const [normalLogin, setNormalLogin] = useState(false)
  const [tenantList, setTenantList] = useState<TenantOption[]>([])
  const [showTenantListModal, setShowTenantListModal] = useState(false)
  const [socialLogged, setSocialLogged] = useState(false)
  const [socialEmail, setSocialEmail] = useState('')
  const [loginType, setLoginType] = useState<'Google' | 'Microsoft' | ''>('')
  const [selectedTenantId, setSelectedTenantId] = useState<
    number | string | null
  >(null)
  const [chooserStep, setChooserStep] = useState<'account' | 'version'>(
    'version',
  )
  const [versionFilter, setVersionFilter] = useState<'v5' | 'v6' | null>(null)
  // Two-factor sign in: the password was right, the code step is next.
  const [twoFactor, setTwoFactor] = useState<null | {
    challenge: TwoFactorChallenge
    email: string
    tenantId?: number | string
  }>(null)

  // The same step for a Classic (V5) account.
  const [classicMfa, setClassicMfa] = useState<ClassicMfaSignIn | null>(null)

  // A Classic account that accepts only Microsoft, Google or a password, when something else was used. The message is
  // in `error`; the account list shows the way to continue.
  const [requiredSignIn, setRequiredSignIn] = useState<null | {
    account: TenantOption
    method: RequiredSignIn
  }>(null)
  const [accountPassword, setAccountPassword] = useState('')
  // Google answers in a callback: the Classic account its window was opened for.
  const googleAccount = useRef<null | TenantOption>(null)
  /** The V6 workspace whose password sign-in was refused: Microsoft / Google then signs in to that one. */
  const providerTenant = useRef<null | number | string>(null)
  const accountPasswordInput = useRef<HTMLInputElement>(null)
  // Microsoft and Google sign-ins already done on this page, so another account of the same type does not ask again.
  const socialSignIns = useRef<Partial<Record<'Google' | 'Microsoft', string>>>(
    {},
  )

  // The password box under the account list takes the cursor when it appears, and again after a wrong password.
  const passwordStepOpen = requiredSignIn?.method === 'password'
  useEffect(() => {
    if (!passwordStepOpen || loading) return
    // A wrong password stays in the box, selected, so typing replaces it.
    accountPasswordInput.current?.focus()
    accountPasswordInput.current?.select()
  }, [passwordStepOpen, loading, requiredSignIn?.account])

  // === environment-based flags (computed in Vue) ===
  const origin =
    globalThis.window === undefined ? '' : globalThis.location.origin

  const {
    checkAdLogin,
    checkForgot,
    checkTenant,
    checkTenantLogin,
    isOnpremiseTenant,
    // checkTenantSocialLogin // not strictly needed in this React version
  } = useMemo(() => {
    const o = origin

    const tenant =
      o === 'https://edmsuat.sobhaapps.com' ||
      o === 'https://edms.sobhaapps.com' ||
      o === 'https://ag-appsvc01.azurewebsites.net' ||
      o === 'https://ag-appsvc05.azurewebsites.net' ||
      o === 'https://ezappdev01.frankmortgage.com' ||
      o === 'https://agentprd01.azurewebsites.net'

    const tenantLogin =
      o === 'https://edmsuat.sobhaapps.com' ||
      o === 'https://edms.sobhaapps.com'

    const tenantSocialLogin = !(
      o === 'https://ag-appsvc01.azurewebsites.net' ||
      o === 'https://ag-appsvc05.azurewebsites.net' ||
      o === 'https://ezappdev01.frankmortgage.com' ||
      o === 'https://agentprd01.azurewebsites.net'
    )

    const adLogin = o === 'http://172.16.1.118'
    const forgot = o === 'http://localhost:8080'
    const onPremise = o === 'https://dfms.m2p.app'

    return {
      checkAdLogin: adLogin,
      checkForgot: forgot,
      checkTenant: tenant,
      checkTenantLogin: tenantLogin,
      checkTenantSocialLogin: tenantSocialLogin,
      isOnpremiseTenant: onPremise,
    }
  }, [origin])

  const formatAuthErrorMessage = (errorMsg?: string | null): string => {
    if (!errorMsg || typeof errorMsg !== 'string') return ''
    const match = errorMsg.match(
      /you should (?:log\s*in|sign\s*in) with\s+(.+?)\.?$/i,
    )
    if (match) {
      const rawType = match[1].trim()
      if (rawType.toLowerCase() === 'password') {
        return t`Please sign in with your email and password to continue.`
      }
      const loginType = /^[a-z]+$/.test(rawType)
        ? rawType.charAt(0).toUpperCase() + rawType.slice(1)
        : rawType
      return t`Please sign in with ${loginType} to continue.`
    }
    return errorMsg
  }

  // === navigation after successful login ===
  const handleLoggedNavigation = async () => {
    await redirectAfterLogin({ navigate, redirectTo, shareTenantId })
  }

  const persistV6IdentityData = (
    data: unknown,
    usedTenantId?: string | number,
  ) => {
    if (!data) return
    const identityRecord = asIdentityRecord(data) || {}
    setToLocalStorage(identityRecord, 'identity')
    const finalTenantId = String(
      identityRecord.tenantId || usedTenantId || brandingTenantId || '',
    )
    if (finalTenantId) {
      setToLocalStorage(finalTenantId, 'tenantId', 'STRING')
    }
    authUserStore.getState().setIdentity(identityRecord as any)
  }

  const completeSignIn = async (
    data: unknown,
    signedEmail: string,
    usedTenantId?: string | number,
  ) => {
    const challenge = getTwoFactorChallenge(data)
    if (challenge) {
      setShowTenantListModal(false)
      setTwoFactor({
        challenge,
        email: signedEmail,
        tenantId: usedTenantId ?? challenge.tenantId,
      })
      return
    }
    // After a 2FA code the code screen stays up (showing "Signing you in…") until the app has moved on,
    // so the sign-in form does not flash back while the session loads.
    if (onSignedIn) {
      const identity = asIdentityRecord(data) || {}
      const accessToken = extractAccessToken(data)
      if (!accessToken) {
        setError(t`Sign in succeeded but no access token was returned.`)
        return
      }
      showToast({ message: t`Successfully logged in`, variant: 'success' })
      await onSignedIn({
        accessToken,
        email: String(identity.email || signedEmail),
        identity,
        tenantId: String(
          identity.tenantId || usedTenantId || brandingTenantId || '',
        ),
      })
      return
    }

    showToast({ message: t`Successfully logged in`, variant: 'success' })
    await handleLoggedNavigation()
  }

  const enterClassicFromIdentity = (identity: unknown) => {
    if (!persistClassicIdentity(identity)) {
      setError(t`Classic sign-in succeeded but the session could not be saved.`)
      return false
    }
    showToast({ message: t`Successfully logged in`, variant: 'success' })
    enterClassic()
    return true
  }

  const completeClassicSignIn = async (
    account: TenantOption,
    credentials?: { email: string; loginType: string } | { password: string },
    /** What was already given on this page has been tried for this account. */
    reused = false,
  ) => {
    const social =
      credentials && 'loginType' in credentials ? credentials : undefined
    const newPassword =
      credentials && 'password' in credentials ? credentials.password : ''
    const classicPassword = newPassword || password
    // requiredSignIn stays set while this runs, so the password / Microsoft screen of the chosen account stays on screen
    // instead of falling back to the account list. Every way out below clears or replaces it.

    if (account.readyIdentity) {
      setRequiredSignIn(null)
      enterClassicFromIdentity(account.readyIdentity)
      return
    }

    const tenantId = account.value === 'current' ? undefined : account.value
    const isSocial = !newPassword && Boolean(social?.loginType || socialLogged)
    const classicEmail = String(
      social?.email || account.email || socialEmail || email,
    )

    const startMfa = async (reply: unknown) => {
      const { challenge, error: mfaError } = await toClassicMfaChallenge(
        reply,
        classicEmail,
        tenantId,
      )
      setRequiredSignIn(null)
      if (!challenge) {
        setError(mfaError || t`Unable to sign in`)
        return
      }
      setShowTenantListModal(false)
      setClassicMfa({
        challenge,
        email: classicEmail,
        password: classicPassword,
        tenantId,
      })
    }

    if (account.mfaReply) {
      await startMfa(account.mfaReply)
      return
    }

    const usedLoginType = social?.loginType || loginType || 'Google'
    const { data, error, mfa } = isSocial
      ? await socialLoginClassic(
          {
            email: classicEmail,
            loginType: usedLoginType,
          },
          tenantId,
        )
      : await loginClassic(
          { email: classicEmail, password: classicPassword },
          tenantId,
        )

    if (mfa) {
      await startMfa(data)
      return
    }

    if (error || !data) {
      setError(formatAuthErrorMessage(error) || t`Unable to sign in`)
      const method = getRequiredSignIn(error)
      // Refused for the very method it asks for: offering it again would go round in circles.
      if (method && method !== (isSocial ? usedLoginType : 'password')) {
        const given = reused ? null : getGivenCredentials(account, method)
        if (given) {
          setError(null)
          await completeClassicSignIn(
            given.email ? { ...account, email: given.email } : account,
            given,
            true,
          )
          return
        }
        setAccountPassword('')
        // The heading of the password screen already says it: no second "Please sign in with…" line.
        if (method === 'password') setError(null)
        setRequiredSignIn({ account, method })
        await openRequiredSignIn(account, method)
      } else if (!isSocial) {
        // A wrong password, from this box or from the first page: show the box under the list, so it can be typed
        // again for this account without choosing the version and account over.
        setRequiredSignIn({ account, method: 'password' })
      } else {
        setRequiredSignIn(null)
      }
      return
    }

    if (!enterClassicFromIdentity(data)) setRequiredSignIn(null)
  }

  /** The password or the Microsoft / Google sign-in this person already gave for this account's email, if any. */
  const getGivenCredentials = (
    account: TenantOption,
    method: RequiredSignIn,
  ) => {
    if (method === 'password') {
      return password && isSameSignInEmail(account.email, email)
        ? { password }
        : null
    }
    const signedEmail = socialSignIns.current[method]
    return signedEmail && isSameSignInEmail(account.email, signedEmail)
      ? { email: signedEmail, loginType: method }
      : null
  }

  /** Opens the Microsoft or Google window a Classic account asks for, then signs in to that account. */
  const openRequiredSignIn = async (
    account: TenantOption,
    method: RequiredSignIn,
  ) => {
    if (method === 'Microsoft') await handleMicrosoftLogin(account)
    if (method === 'Google') {
      googleAccount.current = account
      googleLogin({ hint: account.email })
    }
  }

  /** The Microsoft or Google sign-in for one Classic account is done: it must be that account's own email. */
  const finishRequiredSignIn = async (
    account: TenantOption,
    signedEmail: string,
    method: 'Google' | 'Microsoft',
  ) => {
    if (!isSameSignInEmail(account.email, signedEmail)) {
      const accountEmail = account.email
      setError(
        t`You signed in to ${method} as ${signedEmail}. Please use ${accountEmail} for this account.`,
      )
      return
    }
    setError(null)
    // Only the email Microsoft or Google confirmed is sent on.
    await completeClassicSignIn(
      { ...account, email: signedEmail },
      { email: signedEmail, loginType: method },
    )
  }

  /**
   * Sign-in found no workspace: the person may have created an account (Complete setup) without activating it. Then
   * the saved details come back and sign-up resumes at Personalize. True when it resumed.
   */
  const resumeSignup = async (
    signInEmail: string,
    credentials: SignInCredentials,
  ): Promise<boolean> => {
    const data = await findPendingSignup(signInEmail, credentials)
    if (!data) return false
    continuePendingSignup(data, credentials)
    return true
  }

  /** The saved, not yet activated sign-up for this email (checked with the same password / social token), if any. */
  const findPendingSignup = async (
    signInEmail: string,
    credentials: SignInCredentials,
  ): Promise<null | PendingSignupDetails> => {
    // Share links, branded and embedded sign-ins always sign in to a known workspace.
    if (onSignedIn || shareTenantId || brandingTenantId || !signInEmail)
      return null
    const { data } = await resumePendingSignup(signInEmail, credentials)
    return data
  }

  /** Opens onboarding where the saved sign-up stopped (Personalize, or Activate when Personalize was done). */
  const continuePendingSignup = (
    data: PendingSignupDetails,
    credentials: SignInCredentials,
  ) => {
    const { resetSignUpUserData, setSignUpUserData } = authUserStore.getState()
    resetSignUpUserData()
    setSignUpUserData({
      email: data.email,
      firstName: data.firstName ?? '',
      lastName: data.lastName ?? '',
      licenseType: '3',
      loginType: data.loginType,
      organisation: data.organisation ?? '',
      password: 'password' in credentials ? credentials.password : '',
    })
    onBoardingStore.getState().setTermsAccepted(true)
    // Personalize was done before signing out: open Activate with those answers. Otherwise start at Personalize.
    onBoardingStore
      .getState()
      .setResume(
        data.step && data.step > FIRST_STEP ? data.step : null,
        data.answers ?? {},
      )
    showToast({
      message: t`Welcome back. Let's finish setting up your workspace.`,
      variant: 'success',
    })
    void navigate({ params: { token: 'new' }, to: '/on-boarding/$token' })
  }

  /**
   * "Select account": the workspaces this email can sign in to, plus a sign-up it started but has not finished
   * (catalog.PendingSignups). That one is listed last, tagged "Sign-up pending".
   */
  const showAccountChooser = async (
    accounts: TenantOption[],
    signInEmail: string,
    credentials: SignInCredentials,
  ) => {
    const pending = await findPendingSignup(signInEmail, credentials)
    setTenantList(
      pending
        ? [
            ...accounts,
            {
              email: pending.email,
              id: PENDING_SIGNUP_OPTION_ID,
              label: pending.organisation?.trim() || t`New workspace`,
              pendingSignup: pending,
              product: 'v6',
              value: PENDING_SIGNUP_OPTION_ID,
            },
          ]
        : accounts,
    )
    setShowTenantListModal(true)
  }

  // === EMAIL + PASSWORD LOGIN (with tenant + social support) ===
  const signInSocial = async (
    tenantId?: number | string,
    sEmail = socialEmail,
    sType = loginType,
  ) => {
    const payload = {
      email: sEmail,
      loggedFrom: 'WEB',
      loginType: sType,
    }

    let resolvedTenantId = tenantId
    let classicRefusal: DirectoryLookupResult['classicRefusal']

    if (
      isClassicGatewayEnabled() &&
      persistIdentity &&
      !onSignedIn &&
      resolvedTenantId == null &&
      !shareTenantId &&
      !brandingTenantId
    ) {
      const directory = await lookupSocialDirectories({
        email: sEmail,
        loginType: sType || 'Google',
      })
      classicRefusal = directory.classicRefusal

      if (directory.accounts.length === 1) {
        const account = directory.accounts[0]
        if (account.product === 'v5') {
          await completeClassicSignIn(account, {
            email: sEmail,
            loginType: sType || 'Google',
          })
          return
        }
        resolvedTenantId = account.value
      } else if (directory.accounts.length > 1) {
        await showAccountChooser(directory.accounts, sEmail, {
          provider: sType || 'Google',
        })
        return
      }
    }

    const targetTenantId =
      resolvedTenantId || shareTenantId || brandingTenantId || undefined
    const { data, error, status } = await apiRouter.socialLogin(
      payload,
      targetTenantId,
      { persistIdentity },
    )

    if (error) {
      // Only when no workspace was chosen: a refusal from a chosen workspace must show its own message, not open sign-up.
      if (
        !targetTenantId &&
        (await resumeSignup(sEmail, { provider: sType || 'Google' }))
      )
        return
      setError(formatAuthErrorMessage(classicRefusal || error))
      setLoading(false)
      setShowTenantListModal(false)
      // This workspace signs in with the other one of Microsoft / Google: open that, once (a provider already used
      // in this sign-in is never asked again, so the two cannot send the person round in circles).
      const required = getRequiredSignIn(error)
      if (
        targetTenantId &&
        (required === 'Microsoft' || required === 'Google') &&
        required !== (sType || 'Google') &&
        !socialSignIns.current[required]
      ) {
        await openProviderForV6(error, targetTenantId)
      }
      return
    }

    if (status === 300 && Array.isArray(data)) {
      const mapped: TenantOption[] = data.map((tenant: any) => ({
        email: tenant.email,
        id: tenant.id,
        label: tenant.name,
        product: 'v6' as const,
        value: tenant.id,
      }))
      await showAccountChooser(mapped, sEmail, {
        provider: sType || 'Google',
      })
    } else {
      await completeSignIn(data, sEmail, targetTenantId)
    }
  }

  const signIn = async (
    tenantId?: number | string,
    isSocialFlow = socialLogged,
    sEmail = socialEmail,
    sType = loginType,
  ) => {
    try {
      setError(null)
      setLoading(true)

      // SOCIAL BRANCH (Google / Microsoft)
      if (isSocialFlow) {
        await signInSocial(tenantId, sEmail, sType)
        return
      }

      // NORMAL LOGIN BRANCH
      const payload = {
        email,
        loggedFrom: 'WEB',
        password,
      }
      let classicRefusal: DirectoryLookupResult['classicRefusal']

      if (
        isClassicGatewayEnabled() &&
        persistIdentity &&
        !onSignedIn &&
        tenantId == null &&
        !shareTenantId &&
        !brandingTenantId
      ) {
        const directory = await lookupLoginDirectories(payload)
        classicRefusal = directory.classicRefusal
        if (directory.accounts.length === 1) {
          const account = directory.accounts[0]
          if (account.product === 'v5') {
            await completeClassicSignIn(account)
            return
          }

          const { data, error, status } = await apiRouter.login(
            payload,
            account.value,
            { persistIdentity },
          )
          if (error) {
            setError(formatAuthErrorMessage(error))
            await openProviderForV6(error, account.value)
            return
          }
          if (status === 300 && Array.isArray(data)) {
            await showAccountChooser(
              data.map((tenant) => {
                const row = tenant as {
                  email?: string
                  id?: number | string
                  name?: string
                }
                const id = row.id ?? ''
                return {
                  email: String(row.email || email),
                  id,
                  label: String(row.name || id),
                  product: 'v6' as const,
                  value: id,
                }
              }),
              email,
              { password },
            )
            return
          }
          await completeSignIn(data, email, account.value)
          return
        }

        if (directory.accounts.length > 1) {
          await showAccountChooser(directory.accounts, email, { password })
          return
        }
        // No Classic/V6 mix found — keep the current V6 login path.
      }

      const targetTenantId =
        tenantId || shareTenantId || brandingTenantId || undefined
      const { data, error, status } = await apiRouter.login(
        payload,
        targetTenantId,
        { persistIdentity },
      )

      if (error) {
        if (!targetTenantId && (await resumeSignup(email, { password }))) return
        setLoading(false)
        setShowTenantListModal(false)
        setError(formatAuthErrorMessage(classicRefusal || error))
        const method = getRequiredSignIn(classicRefusal)
        if (!method && (await openProviderForV6(error, targetTenantId))) return
        if (method && method !== 'password') {
          await openRequiredSignIn(
            {
              email,
              id: 'v5:current',
              label: '',
              product: 'v5',
              value: 'current',
            },
            method,
          )
        }
        return
      }

      if (status === 300 && Array.isArray(data)) {
        const mapped: TenantOption[] = data.map((tenant: any) => ({
          email: tenant.email,
          id: tenant.id,
          label: tenant.name,
          product: 'v6',
          value: tenant.id,
        }))
        await showAccountChooser(mapped, email, { password })
      } else {
        await completeSignIn(data, email, targetTenantId)
      }
    } catch (e: any) {
      console.error(e)
      setError(e?.message ?? t`Unable to sign in`)
    } finally {
      setLoading(false)
    }
  }

  /**
   * V6 refused the password because this person signs in with Microsoft or Google: open that window for the same
   * workspace instead of leaving only the message. Returns whether a window was opened.
   */
  const openProviderForV6 = async (
    refusal: null | string | undefined,
    tenantId?: number | string,
  ) => {
    const method = getRequiredSignIn(refusal)
    if (method !== 'Microsoft' && method !== 'Google') return false
    providerTenant.current = tenantId ?? null
    if (method === 'Microsoft') await handleMicrosoftLogin()
    else {
      googleAccount.current = null
      googleLogin({ hint: email })
    }
    return true
  }

  const validate = async () => {
    setSocialLogged(false)
    setSocialEmail('')
    setLoginType('')

    if (!email) {
      setError(t`Please enter your email address.`)
      return
    }
    if (!password) {
      setError(t`Please enter your password.`)
      return
    }

    await signIn()
  }

  // === TENANT EMAIL VALIDATION (for checkTenantLogin origins) ===
  const validateEmail = async () => {
    try {
      setError(null)
      setLoading(true)

      if (!email) {
        setError(t`Please enter your email address.`)
        setLoading(false)
        return
      }

      const { data, error } = await authApiV6.emailValidate(1, { email })

      if (error) {
        setError(error)
        setLoading(false)
        return
      }

      setLoading(false)

      if (data === 'User') {
        setNormalLogin(true)
      } else if (data === 'ADUser') {
        await handleMicrosoftLogin()
      }
    } catch (e: any) {
      console.error(e)
      setError(e?.message ?? t`Error validating email`)
      setLoading(false)
    }
  }

  // === GOOGLE LOGIN (mirrors Vue googleSignIn flow) ===
  const googleLogin = useGoogleLogin({
    scope: 'openid profile email',
    onError: () => {
      googleAccount.current = null
      providerTenant.current = null
      setError(t`We couldn't sign you in with Google. Please try again.`)
    },
    // Window blocked or closed: the message and the button to open it again stay.
    onNonOAuthError: () => {
      googleAccount.current = null
      providerTenant.current = null
    },
    onSuccess: async (tokenResponse) => {
      const account = googleAccount.current
      googleAccount.current = null
      try {
        setError(null)
        setLoading(true)

        // fetch userinfo to get email (GIS only gives token)
        const res = await fetch(
          'https://www.googleapis.com/oauth2/v3/userinfo',
          {
            headers: {
              Authorization: `Bearer ${tokenResponse.access_token}`,
            },
          },
        )
        const profile = await res.json()
        setSocialProof({
          accessToken: tokenResponse.access_token,
          email: String(profile.email || ''),
          provider: 'google',
        })

        const gEmail: string = profile.email
        if (!gEmail) {
          throw new Error(
            t`We couldn't get your email address from Google. Please try again.`,
          )
        }

        socialSignIns.current.Google = gEmail
        if (account) {
          await finishRequiredSignIn(account, gEmail, 'Google')
          return
        }

        setSocialEmail(gEmail)
        setSocialLogged(true)
        setLoginType('Google')

        // same pattern as Vue: mark social & run signIn()
        const chosenTenant = providerTenant.current ?? undefined
        providerTenant.current = null
        await signIn(chosenTenant, true, gEmail, 'Google')
      } catch (e: any) {
        console.error(e)
        setError(e?.message ?? t`Google sign-in failed`)
      } finally {
        setLoading(false)
      }
    },
  })

  const handleGoogleLogin = async () => {
    googleAccount.current = null
    googleLogin()
  }

  // === MICROSOFT LOGIN (mirrors Vue microsoftSignIn flow) ===
  const handleMicrosoftLogin = async (classicAccount?: TenantOption) => {
    try {
      // For a chosen account the message says why the window opens: keep it.
      if (!classicAccount) setError(null)
      setLoading(true)

      const loginResponse = await msalInstance.loginPopup({
        loginHint: classicAccount?.email || email || undefined,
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

      if (!msEmail) {
        throw new Error(t`No email returned from Microsoft`)
      }

      socialSignIns.current.Microsoft = msEmail
      if (classicAccount) {
        await finishRequiredSignIn(classicAccount, msEmail, 'Microsoft')
        return
      }

      setSocialEmail(msEmail)
      setSocialLogged(true)
      setLoginType('Microsoft')

      const chosenTenant = providerTenant.current ?? undefined
      providerTenant.current = null
      await signIn(chosenTenant, true, msEmail, 'Microsoft')
    } catch (e: any) {
      providerTenant.current = null
      const errorMsg = e?.message || ''
      // The user closed the Microsoft popup: not an error, so show nothing.
      if (
        errorMsg.includes('user_cancelled') ||
        errorMsg.includes('User cancelled the flow')
      ) {
        return
      }
      // The browser blocked the window: the message and the button to open it again stay.
      if (
        classicAccount &&
        /popup_window_error|empty_window_error/.test(
          `${e?.errorCode || ''} ${errorMsg}`,
        )
      ) {
        return
      }
      console.error(e)
      setError(errorMsg || t`Microsoft sign-in failed`)
    } finally {
      setLoading(false)
    }
  }

  // === TENANT SELECTION (status 300) ===
  const handleTenantClick = async (tenantId: number | string) => {
    const selected = tenantList.find(
      (tenant) => String(tenant.id) === String(tenantId),
    )
    setSelectedTenantId(tenantId)
    if (selected?.pendingSignup) {
      continuePendingSignup(
        selected.pendingSignup,
        socialLogged ? { provider: loginType || 'Google' } : { password },
      )
      return
    }
    setError(null)
    setRequiredSignIn(null)
    setLoading(true)
    try {
      if (selected?.product === 'v5') {
        await completeClassicSignIn(
          selected,
          loginType ? { email: socialEmail || email, loginType } : undefined,
        )
        return
      }
      await signIn(selected?.value ?? tenantId)
    } finally {
      setLoading(false)
    }
  }

  /** The button or password box under the account list. */
  const continueRequiredSignIn = async () => {
    if (!requiredSignIn || loading) return
    const { account, method } = requiredSignIn
    if (method !== 'password') {
      await openRequiredSignIn(account, method)
      return
    }
    if (!accountPassword) {
      setError(t`Please enter your password.`)
      return
    }
    setError(null)
    setLoading(true)
    try {
      await completeClassicSignIn(account, { password: accountPassword })
    } finally {
      setLoading(false)
    }
  }

  const handleBackToSignIn = () => {
    setRequiredSignIn(null)
    setAccountPassword('')
    socialSignIns.current = {}
    setShowTenantListModal(false)
    setTenantList([])
    setSocialLogged(false)
    setSocialEmail('')
    setLoginType('')
    setSelectedTenantId(null)
    setChooserStep('version')
    setVersionFilter(null)
    setError(null)
  }

  const forgotPassword = () =>
    navigate({
      to: resolveAuthPath(
        '/forgot-password',
        isWhiteLabel,
      ) as NavigateOptions['to'],
    })

  // The link row and the Sign In button sit in a column that already has 24px between items, so they pull
  // back 8px to leave an even 16px above and below the link.
  const showForgotRow = !checkAdLogin && (showForgotPassword ?? true)

  const showGoogle = !socialProviders || socialProviders.includes('Google')
  const showMicrosoft =
    !socialProviders || socialProviders.includes('Microsoft')

  // === derived welcome texts (matches Vue copy) ===
  let welcomeDescription = t`Hi, Welcome!`
  if (!checkTenant) {
    const appName = branding?.name
      ? branding.name
      : isWhiteLabel
        ? 'your workspace'
        : isOnpremiseTenant
          ? 'APP'
          : 'EZOFIS'
    welcomeDescription = t`Hi, Welcome back to ${appName}`
  }

  if (classicMfa) {
    return (
      <ClassicTwoFactorStep
        signIn={classicMfa}
        onBack={() => {
          setClassicMfa(null)
          setPassword('')
          handleBackToSignIn()
        }}
        onSignedIn={enterClassicFromIdentity}
      />
    )
  }

  if (twoFactor) {
    return (
      <TwoFactorSignInStep
        challenge={twoFactor.challenge}
        email={twoFactor.email}
        persistIdentity={persistIdentity}
        onBack={() => {
          setTwoFactor(null)
          setPassword('')
          setError(null)
        }}
        onResend={async () => {
          await signIn(twoFactor.tenantId)
          showToast({
            message: t`We sent a new code to ${twoFactor.email}.`,
            variant: 'success',
          })
        }}
        onSignedIn={(data) =>
          completeSignIn(data, twoFactor.email, twoFactor.tenantId)
        }
      />
    )
  }

  // Account picker (multiple V6 tenants) vs version picker (Current vs Classic)
  if (showTenantListModal && tenantList.length > 0) {
    const accountEmail = socialLogged ? socialEmail : email
    const currentAccounts = tenantList.filter((item) => item.product !== 'v5')
    const classicAccounts = tenantList.filter((item) => item.product === 'v5')
    const needsVersionChoice =
      currentAccounts.length > 0 && classicAccounts.length > 0
    // Once an account is chosen and needs its own sign-in, the screen is about that account only.
    const chosenAccount = requiredSignIn?.account
    const showingVersion =
      needsVersionChoice && chooserStep === 'version' && !chosenAccount
    const accountOptions = showingVersion
      ? []
      : versionFilter === 'v5'
        ? classicAccounts
        : versionFilter === 'v6'
          ? currentAccounts
          : tenantList

    const chosenName = chosenAccount
      ? chosenAccount.label.trim() || chosenAccount.email || accountEmail
      : ''
    const chosenEmail = chosenAccount?.email || accountEmail
    const chosenMethod = requiredSignIn?.method

    const handleChooserBack = () => {
      if (chosenAccount) {
        setError(null)
        setRequiredSignIn(null)
        setAccountPassword('')
        setSelectedTenantId(null)
        return
      }
      if (needsVersionChoice && chooserStep === 'account') {
        setError(null)
        setRequiredSignIn(null)
        setChooserStep('version')
        setVersionFilter(null)
        setSelectedTenantId(null)
        return
      }
      handleBackToSignIn()
    }

    const handleVersionSelect = async (product: 'v5' | 'v6') => {
      setVersionFilter(product)
      const accounts = product === 'v5' ? classicAccounts : currentAccounts
      if (accounts.length === 1) {
        await handleTenantClick(accounts[0].id)
        return
      }
      setChooserStep('account')
    }

    const renderRowAction = (isLoadingThis: boolean) =>
      isLoadingThis ? (
        <motion.div
          animate={{ rotate: 360 }}
          transition={{ duration: 1, ease: 'linear', repeat: Infinity }}
        >
          <Icon
            className='size-4 shrink-0 text-primary-11'
            name='tabler:loader-2'
          />
        </motion.div>
      ) : (
        <Icon
          className='size-4 shrink-0 text-gray-8 group-hover:text-primary-11'
          name='tabler:chevron-right'
        />
      )

    return (
      <motion.div
        animate={{ opacity: 1, y: 0 }}
        className='space-y-3'
        initial={{ opacity: 0, y: 8 }}
        transition={{ duration: 0.2 }}
      >
        <button
          className='group flex cursor-pointer items-center gap-1.5 text-13 font-medium text-gray-11 transition-colors duration-200 hover:text-primary-11 active:text-primary-12'
          type='button'
          onClick={handleChooserBack}
        >
          <Icon
            className='text-gray-9 group-hover:text-primary-11'
            name='tabler:arrow-left'
          />
          <span>
            {chosenAccount
              ? needsVersionChoice && chooserStep === 'version'
                ? t`Back to versions`
                : t`Back to accounts`
              : needsVersionChoice && chooserStep === 'account'
                ? t`Back to versions`
                : t`Back to sign in`}
          </span>
        </button>

        {showingVersion ? (
          <>
            <Title
              description={t`Your account has access to both versions. Pick the one you want to continue with.`}
              level={2}
              title={t`Choose a version`}
            />

            <div className='space-y-3 pt-1'>
              <button
                disabled={loading}
                type='button'
                className={cn(
                  'group flex w-full cursor-pointer items-center gap-3.5 rounded-2xl border-2 bg-surface-primary p-4 text-left transition-all duration-200',
                  'border-purple-9 shadow-xs hover:border-purple-10 hover:shadow-sm active:scale-[0.995]',
                  loading && versionFilter === 'v6'
                    ? 'border-purple-10 bg-purple-1'
                    : 'border-purple-9',
                )}
                onClick={() => handleVersionSelect('v6')}
              >
                <div className='flex size-11 shrink-0 items-center justify-center rounded-xl bg-purple-3'>
                  <AiBrandIcon className='size-5' variant='outline-purple' />
                </div>
                <div className='min-w-0 flex-1'>
                  <div className='flex items-center gap-2'>
                    <span className='truncate text-15 font-bold text-gray-13'>
                      {t`EZOFIS`}
                    </span>
                    <Badge
                      className='rounded-full px-2.5 py-0.5 text-11 font-medium'
                      color='purple'
                      label={t`Current`}
                    />
                    <Badge
                      className='rounded-full px-2.5 py-0.5 text-11 font-medium'
                      color='blue'
                      label={t`Recommended`}
                    />
                  </div>
                  <p className='mt-1 text-13 text-gray-11'>
                    {t`AI-powered workspace with smart search and agents`}
                  </p>
                </div>
                {renderRowAction(loading && versionFilter === 'v6')}
              </button>

              <button
                disabled={loading}
                type='button'
                className={cn(
                  'group flex w-full cursor-pointer items-center gap-3.5 rounded-2xl border bg-surface-primary p-4 text-left transition-all duration-200',
                  'border-gray-4 hover:border-gray-6 hover:shadow-xs active:scale-[0.995]',
                  loading && versionFilter === 'v5'
                    ? 'border-primary-8 bg-primary-1'
                    : 'border-gray-4',
                )}
                onClick={() => handleVersionSelect('v5')}
              >
                <div className='flex size-11 shrink-0 items-center justify-center rounded-xl bg-gray-3'>
                  <Icon
                    className='size-5 text-gray-11'
                    name='tabler:layers-intersect'
                  />
                </div>
                <div className='min-w-0 flex-1'>
                  <div className='flex items-center gap-2'>
                    <span className='truncate text-15 font-bold text-gray-13'>
                      {t`EZOFIS`}
                    </span>
                    <Badge
                      className='rounded-full px-2.5 py-0.5 text-11 font-medium'
                      color='gray'
                      label={t`Classic`}
                    />
                  </div>
                  <p className='mt-1 text-13 text-gray-11'>
                    {t`The familiar EZOFIS experience, unchanged`}
                  </p>
                </div>
                {renderRowAction(loading && versionFilter === 'v5')}
              </button>
            </div>
          </>
        ) : (
          <>
            <Title
              level={2}
              description={
                chosenMethod === 'password'
                  ? t`${chosenName} signs in with a password. Enter the password for ${chosenEmail}.`
                  : chosenMethod
                    ? t`${chosenName} signs in with ${chosenMethod}. Use ${chosenEmail}.`
                    : versionFilter === 'v5'
                      ? t`It looks like ${accountEmail} has more than one Classic account. Which one do you want to use?`
                      : versionFilter === 'v6'
                        ? t`It looks like ${accountEmail} has more than one Current account. Which one do you want to use?`
                        : t`It looks like ${accountEmail} is used with more than one account. Which account do you want to use?`
              }
              title={
                chosenMethod === 'password'
                  ? t`Enter your password`
                  : chosenMethod
                    ? t`Continue with ${chosenMethod}`
                    : t`Select account`
              }
            />

            {chosenAccount ? null : (
              <div className='space-y-2'>
                {accountOptions.map((tenant) => {
                  const isSelected =
                    selectedTenantId != null &&
                    String(selectedTenantId) === String(tenant.id)
                  const isLoadingThis = loading && isSelected
                  const optionName =
                    tenant.label.trim() || tenant.email || accountEmail

                  return (
                    <button
                      disabled={loading}
                      key={tenant.id}
                      type='button'
                      className={cn(
                        'group flex w-full cursor-pointer items-center gap-3 rounded-xl border bg-surface-primary px-3 py-2.5 text-left transition-colors duration-200',
                        'hover:border-primary-6 hover:bg-primary-1 active:bg-primary-2',
                        isLoadingThis
                          ? 'border-primary-8 bg-primary-1'
                          : 'border-gray-4',
                      )}
                      onClick={() => handleTenantClick(tenant.id)}
                    >
                      <div className='flex size-9 shrink-0 items-center justify-center rounded-full bg-primary-3'>
                        <Icon
                          className='size-4 text-primary-11'
                          name='tabler:user'
                        />
                      </div>
                      <span className='min-w-0 flex-1 truncate text-14 font-medium text-gray-13'>
                        {optionName}
                      </span>
                      {tenant.pendingSignup ? (
                        <Badge
                          className='shrink-0 rounded-full px-2.5 py-0.5 text-11 font-medium'
                          color='orange'
                          label={t`Sign-up pending`}
                        />
                      ) : null}
                      {renderRowAction(isLoadingThis)}
                    </button>
                  )
                })}
              </div>
            )}
          </>
        )}

        {error && <Alert text={error} variant='primary' />}

        {requiredSignIn ? (
          <div className='space-y-3'>
            {requiredSignIn.method === 'password' ? (
              <InputPassword
                label={t`Password`}
                ref={accountPasswordInput}
                value={accountPassword}
                showPlaceholder
                leftSection={
                  <Icon className='text-gray-8' name='tabler:lock' />
                }
                onChange={setAccountPassword}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void continueRequiredSignIn()
                }}
              />
            ) : null}
            <Button
              className='w-full justify-center'
              loading={loading}
              label={
                requiredSignIn.method === 'Microsoft'
                  ? t`Continue with Microsoft`
                  : requiredSignIn.method === 'Google'
                    ? t`Continue with Google`
                    : t`Sign In`
              }
              onClick={() => void continueRequiredSignIn()}
            />
          </div>
        ) : null}

        <button
          className='mt-2 cursor-pointer text-13 font-medium text-gray-11 underline hover:text-primary-11 active:text-primary-12'
          type='button'
          onClick={handleBackToSignIn}
        >
          {t`Sign in with a different email address`}
        </button>
      </motion.div>
    )
  }

  return (
    <>
      {branding?.favicon ? (
        <div className='mb-2 flex w-full justify-center'>
          <div className='flex size-20 items-center justify-center rounded-full bg-gray-3'>
            <div className='relative size-16 overflow-hidden rounded-full bg-surface shadow-xs'>
              <img
                alt=''
                className='absolute inset-0 m-auto size-[calc(100%-1.5rem)] object-contain'
                src={branding.favicon}
              />
            </div>
          </div>
        </div>
      ) : (
        <IconIllustrated icon='tabler:user' />
      )}
      <Title
        className='text-center'
        description={welcomeDescription}
        level={1}
        title={t`Sign in to your account`}
      />

      {/* This replaces Legend + checkEnv visual in Vue.
          If you have a Legend component in React, you can render it here based on checkEnv. */}

      {/* === MAIN CONTENT === */}
      {checkTenantLogin ? (
        // === Tenant login flow (Sobha domains) ===
        <>
          {normalLogin ? (
            <>
              {/* Step 2: normal email/password login */}
              <div className='space-y-4'>
                <InputText
                  label={t`Email`}
                  // size='lg'
                  value={email}
                  autoFocus
                  leftSection={
                    <Icon className='text-gray-8' name='tabler:mail' />
                  }
                  placeholder={
                    isWhiteLabel ? 'hello@example.com' : 'hello@ezofis.com'
                  }
                  onChange={(v) => {
                    setEmail(v)
                    setError(null)
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') validate()
                  }}
                />
                <InputPassword
                  label={t`Password`}
                  // size='lg'
                  value={password}
                  showPlaceholder
                  leftSection={
                    <Icon className='text-gray-8' name='tabler:lock' />
                  }
                  onChange={(v) => {
                    setPassword(v)
                    setError(null)
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') validate()
                  }}
                />
                <Button
                  className='w-full justify-center'
                  label={t`Sign in`}
                  loading={loading}
                  size='lg'
                  onClick={validate}
                />
              </div>
              {error && (
                <Alert className='-mt-4 -mb-2' text={error} variant='primary' />
              )}
            </>
          ) : (
            <>
              {/* Step 1: email only + continue */}
              <div className='space-y-4'>
                <InputText
                  label={t`Email`}
                  // size='lg'
                  value={email}
                  autoFocus
                  leftSection={
                    <Icon className='text-gray-8' name='tabler:mail' />
                  }
                  placeholder={
                    isWhiteLabel ? 'hello@example.com' : 'hello@ezofis.com'
                  }
                  onChange={(v) => {
                    setEmail(v)
                    setError(null)
                  }}
                  onKeyDown={(e: any) => {
                    if (e.key === 'Enter') validateEmail()
                  }}
                />
                <Button
                  className='w-full justify-center'
                  label={t`Continue`}
                  loading={loading}
                  size='lg'
                  onClick={validateEmail}
                />
              </div>
              {error && (
                <Alert className='-mt-4 -mb-2' text={error} variant='primary' />
              )}
            </>
          )}
        </>
      ) : (
        // === Generic / AD login flow ===
        <>
          <div className={cn(branding ? 'mt-2 space-y-5' : '-mt-2 space-y-4')}>
            {checkAdLogin ? (
              <>
                {/* AD Login: username + password */}
                <InputText
                  label={t`User name`}
                  placeholder={t`username`}
                  // size='lg'
                  value={email}
                  autoFocus
                  leftSection={
                    <Icon className='text-gray-8' name='tabler:user' />
                  }
                  onChange={(v) => {
                    setEmail(v)
                    setError(null)
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') validate()
                  }}
                />
                <InputPassword
                  label={t`Password`}
                  // size='lg'
                  value={password}
                  showPlaceholder
                  leftSection={
                    <Icon className='text-gray-8' name='tabler:lock' />
                  }
                  onChange={(v) => {
                    setPassword(v)
                    setError(null)
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') validate()
                  }}
                />
              </>
            ) : (
              <>
                {/* Regular login: Email / Username + password */}
                <InputText
                  label={t`Email / Username`}
                  // size='lg'
                  value={email}
                  autoFocus
                  leftSection={
                    <Icon className='text-gray-8' name='tabler:mail' />
                  }
                  placeholder={
                    isWhiteLabel ? 'hello@example.com' : 'hello@ezofis.com'
                  }
                  onChange={(v) => {
                    setEmail(v)
                    setError(null)
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') validate()
                  }}
                />
                <InputPassword
                  label={t`Password`}
                  // size='lg'
                  value={password}
                  showPlaceholder
                  leftSection={
                    <Icon className='text-gray-8' name='tabler:lock' />
                  }
                  onChange={(v) => {
                    setPassword(v)
                    setError(null)
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') validate()
                  }}
                />
              </>
            )}
          </div>

          {/* Remember / Forgot (mirrors Vue's conditional forgot; here always on except AD) */}
          {showForgotRow && (
            <div
              className={cn(
                '-mt-2 flex items-center gap-4',
                (showForgotPassword ?? checkForgot)
                  ? 'justify-between'
                  : 'justify-end',
              )}
            >
              {/* "Keep me logged in" keeps its old rule; the forgot link is for everyone. */}
              {(showForgotPassword ?? checkForgot) && (
                <InputCheckbox
                  checked={rememberMe}
                  label={t`Keep me logged in`}
                  labelClassName='text-gray'
                  onChange={(v) => setRememberMe(Boolean(v))}
                />
              )}

              <button
                className='font-inherit cursor-pointer border-0 bg-transparent p-0 text-gray-11 underline outline-none hover:text-gray-12'
                type='button'
                onClick={forgotPassword}
              >
                {t`Forgot password?`}
              </button>
            </div>
          )}

          <Button
            label={t`Sign In`}
            loading={loading}
            size='lg'
            className={cn(
              'w-full justify-center',
              showForgotRow ? '-mt-2' : branding ? 'mt-6' : 'mt-4',
            )}
            onClick={validate}
          />

          {error && (
            <Alert className='-mt-4 -mb-2' text={error} variant='primary' />
          )}

          {/* Social section – Vue used <SocialAuths>, here we expose Google + Microsoft directly */}
          {!checkAdLogin && showSocial && (showGoogle || showMicrosoft) ? (
            <>
              <Divider
                className={branding ? 'mt-6' : undefined}
                label={t`Or`}
              />
              <div className={cn(branding ? 'mt-5 space-y-4' : 'space-y-3')}>
                {showGoogle ? (
                  <GoogleButton onClick={handleGoogleLogin} />
                ) : null}
                {showMicrosoft ? (
                  <MicrosoftButton onClick={() => handleMicrosoftLogin()} />
                ) : null}
              </div>
            </>
          ) : null}
        </>
      )}
    </>
  )
}

SignInForm.displayName = 'SignInForm'
export default SignInForm
