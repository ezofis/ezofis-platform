import type { AxiosError } from 'axios'
import { msg } from '@lingui/core/macro'
import { useLingui } from '@lingui/react/macro'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useEffect, useMemo, useRef, useState } from 'react'
import { getV6ApiErrorMessage } from '@/api/v6/auth'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import InfoCard from '@/components/base/InfoCard'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputText from '@/components/base/inputs/InputText'
import showToast from '@/components/base/toast/showToast'
import {
  type BillTo,
  type RequestContact,
  requestUpgrade,
  startStarterCheckout,
  type UpgradePlan,
  upgradeRequestQueryKey,
  type UpgradeRequestView,
  useBillingConfig,
  useCurrentLicense,
  useRequestContact,
  useUpgradeRequest,
} from '@/features/license/api'
import ApplyLicenseKeyDialog from '@/features/license/ApplyLicenseKeyDialog'
import {
  loadPaymentTab,
  openPaymentTab,
  reportToAppTab,
} from '@/features/license/checkoutTab'
import useSandboxStore from '@/features/sandbox/useSandboxStore'
import cn from '@/utils/cn'
import { openSettingsPage } from '../../helpers/settingsNavigation'
import SettingsWizardLayout from '../SettingsWizardLayout'
import '@/features/license/license.css'
import './planBilling.css'

type Cycle = 'annual' | 'monthly'

/** Starter list price per user / month, the annual discount, and the one-time setup fee (same as the plan catalogue). */
const STARTER_PRICE = 21
const ANNUAL_DISCOUNT = 0.15
const STARTER_USERS = 10

/** Same limits as the plan catalogue (license_authority.la_plan_catalogue); the API checks them again. */
const PLAN_USERS: Record<UpgradePlan, { max?: number; min: number }> = {
  Business: { min: 25 },
  Enterprise: { min: 100 },
  Starter: { max: STARTER_USERS, min: STARTER_USERS },
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const PHONE = /^\+?[0-9(][0-9 ()\-.]{4,30}$/
/** India GSTIN, e.g. 29ABCDE1234F1Z5 (the API checks it again). */
const GSTIN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/

/** Bill-to countries (ISO codes; names come from the browser in the user's language). */
const COUNTRY_CODES = [
  'IN',
  'AE',
  'AU',
  'BH',
  'BD',
  'CA',
  'DE',
  'EG',
  'FR',
  'GB',
  'HK',
  'ID',
  'IE',
  'IT',
  'JP',
  'KE',
  'KW',
  'LK',
  'MY',
  'NG',
  'NL',
  'NP',
  'NZ',
  'OM',
  'PH',
  'QA',
  'SA',
  'SG',
  'TH',
  'US',
  'VN',
  'ZA',
]

type Address = {
  city: string
  country: string
  gstNumber: string
  line1: string
  line2: string
  postalCode: string
  state: string
}

const STEPS = [
  {
    description: msg`Pick a plan and billing cycle`,
    guide: {
      description: msg`Choose the plan that fits your team and decide whether to be billed monthly or annually. Your workspace, users and data stay exactly as they are.`,
      title: msg`Choose your plan`,
    },
    icon: 'lucide:star',
    title: msg`Plan`,
  },
  {
    description: msg`Invoice address and contact`,
    guide: {
      description: msg`Add the address and contact that print on your invoices. A GST number is optional and is printed for GST input credit.`,
      title: msg`Add your billing details`,
    },
    icon: 'lucide:credit-card',
    title: msg`Billing details`,
  },
]

/** The Billing details form, kept for this browser session so a cancelled payment comes back filled in. */
const DRAFT_KEY = 'ezo-billing-draft'
/** Set when a payment was cancelled: the License page then opens on Billing details with the "cancelled" note. */
export const PAYMENT_CANCELLED_KEY = 'ezo-billing-cancelled'
type Draft = { address: Address; contact: RequestContact }
const readDraft = (): Draft | null => {
  try {
    const raw = sessionStorage.getItem(DRAFT_KEY)
    return raw ? (JSON.parse(raw) as Draft) : null
  } catch {
    return null
  }
}
const takeCancelled = () => {
  try {
    const v = sessionStorage.getItem(PAYMENT_CANCELLED_KEY) === '1'
    sessionStorage.removeItem(PAYMENT_CANCELLED_KEY)
    return v
  } catch {
    return false
  }
}

const fmtDate = (d: Date | null | string) =>
  d
    ? new Date(d).toLocaleDateString(undefined, {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      })
    : ''

type Props = { onBack: () => void }

/**
 * Settings → License & Subscription, and the /upgrade page (every Upgrade button): a two-step wizard (Plan →
 * Billing details, whose button pays or sends the request). Starter billed monthly is paid online through Stripe when the server has it set up;
 * every other choice (annual Starter, Business, Enterprise) is sent to EZOFIS sales, who email the activation code.
 */
export default function PlanBilling({ onBack }: Props) {
  const { i18n, t } = useLingui()
  const queryClient = useQueryClient()
  const current = useCurrentLicense(true)
  const billing = useBillingConfig(true)
  const request = useUpgradeRequest(true)
  const prefill = useRequestContact(true)
  const loadSandbox = useSandboxStore((s) => s.load)
  const setSandboxOpen = useSandboxStore((s) => s.setOpen)

  const [draft] = useState(readDraft)
  // Back from a cancelled payment: open Billing details again, already filled in.
  const [backFromCancel] = useState(takeCancelled)
  const [step, setStep] = useState(() => (backFromCancel && draft ? 1 : 0))
  const [plan, setPlan] = useState<UpgradePlan>('Starter')
  // Card payment on: monthly until picked (Stripe bills Starter monthly; annual goes to EZOFIS sales). Otherwise annual until picked.
  const [cycleChoice, setCycle] = useState<Cycle | null>(null)
  const cycle: Cycle =
    cycleChoice ?? (billing.data?.enabled ? 'monthly' : 'annual')
  const [contact, setContact] = useState<RequestContact>(
    () => draft?.contact ?? { email: '', orgName: '', phone: '' },
  )
  const [address, setAddress] = useState<Address>(
    () =>
      draft?.address ?? {
        city: '',
        country: 'IN',
        gstNumber: '',
        line1: '',
        line2: '',
        postalCode: '',
        state: '',
      },
  )
  useEffect(() => {
    try {
      sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ address, contact }))
    } catch {
      // Storage off (private window): the form just starts empty next time.
    }
  }, [address, contact])
  // Back from Stripe without paying (/upgrade?cancelled=1).
  const [cancelledInTab] = useState(
    () =>
      new URLSearchParams(globalThis.location?.search ?? '').get(
        'cancelled',
      ) === '1',
  )
  const cancelled = cancelledInTab || backFromCancel
  const [contactTouched, setContactTouched] = useState(false)
  // The license email's "Apply license key" button links here with ?apply=1: open the box at once.
  const [applyOpen, setApplyOpen] = useState(
    () =>
      new URLSearchParams(globalThis.location?.search ?? '').get('apply') ===
      '1',
  )
  const [sent, setSent] = useState<null | UpgradeRequestView>(null)

  useEffect(() => {
    if (prefill.data)
      setContact((c) => (c.orgName || c.email ? c : prefill.data))
  }, [prefill.data])

  const lic = current.data
  const isTrial = Boolean(lic?.isTrial)
  const inUse = lic?.usersInUse ?? 1
  const starterTooSmall = inUse > STARTER_USERS
  const users =
    plan === 'Starter' ? STARTER_USERS : Math.max(PLAN_USERS[plan].min, inUse)

  // Same as the App's Upgrade page: Starter is paid online (Stripe) whenever the server has card payment on;
  // Business / Enterprise (and Starter without card payment) go through EZOFIS sales.
  const payOnline = plan === 'Starter'

  const perUser =
    cycle === 'annual'
      ? +(STARTER_PRICE * (1 - ANNUAL_DISCOUNT)).toFixed(2)
      : STARTER_PRICE
  const trialEndText = fmtDate(lic?.termEnd ?? null)

  const trialDaysLeft = useMemo(() => {
    if (!isTrial || !lic?.termEnd) return null
    const ms = new Date(lic.termEnd).getTime() - Date.now()
    return Math.max(0, Math.ceil(ms / 86_400_000))
  }, [isTrial, lic?.termEnd])
  const trialTotal =
    isTrial && lic?.termStart && lic?.termEnd
      ? Math.max(
          1,
          Math.round(
            (new Date(lic.termEnd).getTime() -
              new Date(lic.termStart).getTime()) /
              86_400_000,
          ),
        )
      : 0

  const contactErrors = {
    email: EMAIL.test(contact.email.trim())
      ? undefined
      : t`Enter a valid email address.`,
    orgName: contact.orgName.trim()
      ? undefined
      : t`Enter your organisation name.`,
    phone:
      PHONE.test(contact.phone.trim()) &&
      contact.phone.replace(/\D/g, '').length >= 6
        ? undefined
        : t`Enter a valid phone number, with the country code.`,
  }
  const gst = address.gstNumber.replace(/\s/g, '').toUpperCase()
  const addressErrors = {
    city: address.city.trim() ? undefined : t`Enter the city.`,
    country: address.country ? undefined : t`Choose the country.`,
    gstNumber:
      !gst || (address.country === 'IN' && GSTIN.test(gst))
        ? undefined
        : t`Enter a valid GST number: 15 characters, for example 29ABCDE1234F1Z5.`,
    line1: address.line1.trim() ? undefined : t`Enter the street address.`,
    postalCode: address.postalCode.trim()
      ? undefined
      : t`Enter the postal code.`,
  }
  const contactInvalid = Boolean(
    contactErrors.email ??
    contactErrors.orgName ??
    contactErrors.phone ??
    addressErrors.line1 ??
    addressErrors.city ??
    addressErrors.postalCode ??
    addressErrors.country ??
    addressErrors.gstNumber,
  )
  const billTo: BillTo = {
    city: address.city.trim(),
    country: address.country,
    gstNumber: address.country === 'IN' && gst ? gst : undefined,
    line1: address.line1.trim(),
    line2: address.line2.trim() || undefined,
    name: contact.orgName.trim(),
    postalCode: address.postalCode.trim(),
    state: address.state.trim() || undefined,
  }
  const countryOptions = useMemo(() => {
    const names = new Intl.DisplayNames([i18n.locale, 'en'], {
      type: 'region',
    })
    return COUNTRY_CODES.map((id) => ({ id, name: names.of(id) ?? id })).sort(
      (a, b) => a.name.localeCompare(b.name),
    )
  }, [i18n.locale])
  const planError =
    plan === 'Starter' && starterTooSmall
      ? t`${inUse} people use this workspace. Starter includes ${STARTER_USERS} users; choose Business for more.`
      : null

  const navigate = useNavigate()
  // Stripe opens in its own tab; this tab waits on /upgrade/success. Blocked new tab: Stripe opens here instead.
  const payTab = useRef<null | Window>(null)
  const pay = useMutation({
    mutationFn: startStarterCheckout,
    onError: () => {
      payTab.current?.close()
      payTab.current = null
    },
    onSuccess: ({ sessionId, url }) => {
      const tab = payTab.current
      payTab.current = null
      if (!tab || tab.closed) {
        globalThis.location.assign(url)
        return
      }
      loadPaymentTab(tab, url)
      void navigate({
        search: { session_id: sessionId, wait: '1' },
        to: '/upgrade/success',
      })
    },
  })
  // Stripe's Cancel in the payment tab: tell the app tab that waits for it, then close this tab. With no app tab
  // waiting (Stripe opened in this same tab), go back to Settings → License & Subscription, on Billing details.
  useEffect(() => {
    if (!cancelledInTab) return
    void reportToAppTab('', 'cancelled').then((handled) => {
      if (handled) {
        globalThis.close()
        return
      }
      try {
        sessionStorage.setItem(PAYMENT_CANCELLED_KEY, '1')
      } catch {
        // Storage off: the License page opens on the plans.
      }
      openSettingsPage('license')
      void navigate({
        replace: true,
        search: { page: 'license' },
        to: '/settings',
      })
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cancelledInTab])
  const send = useMutation({
    mutationFn: () =>
      requestUpgrade(plan, users, {
        email: contact.email.trim(),
        orgName: contact.orgName.trim(),
        phone: contact.phone.trim(),
      }),
    onSuccess: (r) => {
      queryClient.setQueryData(upgradeRequestQueryKey, r)
      setSent(r)
    },
  })
  const actionError =
    (pay.error ?? send.error)
      ? getV6ApiErrorMessage(
          ((pay.error ?? send.error) as AxiosError).response?.data,
          t`That did not go through. Try again.`,
        )
      : null

  const steps = useMemo(
    () =>
      STEPS.map((s, i) => ({
        clickable: i === 0 || !planError,
        description: i18n._(s.description),
        disabled: i > 0 && Boolean(planError),
        guide: s.guide,
        icon: s.icon,
        id: i,
        label: i18n._(s.title),
      })),
    [i18n, planError],
  )

  const goTo = (next: number) => {
    if (next > 0 && planError) return
    if (next > 1 && contactInvalid) {
      setContactTouched(true)
      setStep(1)
      return
    }
    setStep(next)
  }

  const confirm = () => {
    if (planError) return setStep(0)
    if (contactInvalid) {
      setContactTouched(true)
      return setStep(1)
    }
    if (payOnline) {
      // Opened inside the click, so the browser allows the new tab.
      payTab.current = openPaymentTab(t`Opening secure payment…`)
      pay.mutate({
        billTo,
        contact: {
          email: contact.email.trim(),
          name: contact.orgName.trim(),
          phone: contact.phone.trim(),
        },
      })
    } else send.mutate()
  }

  const setField = (k: keyof RequestContact) => (v: string) => {
    setContact((c) => ({ ...c, [k]: v }))
    send.reset()
  }
  const setAddr = (k: keyof Address) => (v: string) => {
    setAddress((a) => ({ ...a, [k]: v }))
    pay.reset()
  }

  const cards: {
    creditsLabel: string
    creditsValue: string
    desc: string
    featTitle: string
    features: string[]
    icon: string
    id: UpgradePlan
    priceNote: string
    usersLabel: string
    usersValue: string
  }[] = [
    {
      creditsLabel: t`AI credits / month`,
      creditsValue: '1,500',
      desc: t`For small teams getting started`,
      featTitle: t`Keep working with`,
      features: [
        t`Folders, forms and workflows`,
        t`AI document processing`,
        t`Credits shared by all users`,
      ],
      icon: 'lucide:sparkles',
      id: 'Starter',
      priceNote: '',
      usersLabel: t`users included`,
      usersValue: '10',
    },
    {
      creditsLabel: t`AI credits / year`,
      creditsValue: '60,000+',
      desc: t`For growing teams that automate more`,
      featTitle: t`Starter, plus`,
      features: [t`Multi-agent workflows`, t`API access and ERP connectors`],
      icon: 'lucide:briefcase-business',
      id: 'Business',
      priceNote: t`Custom per-user and credit bundle for 25+ users`,
      usersLabel: t`users or more`,
      usersValue: '25+',
    },
    {
      creditsLabel: t`AI credits / year`,
      creditsValue: '300,000+',
      desc: t`For large or regulated organisations`,
      featTitle: t`Business, plus`,
      features: [
        t`SSO / SAML`,
        t`Advanced audit and retention`,
        t`Cloud, hybrid or on-premise`,
      ],
      icon: 'lucide:building-2',
      id: 'Enterprise',
      priceNote: t`Custom per-user and credit bundle for 100+ users`,
      usersLabel: t`users or more`,
      usersValue: '100+',
    },
  ]
  const isCurrent = (id: UpgradePlan) =>
    Boolean(lic?.isPaid) && lic?.plan === id.toUpperCase()
  const annual = cycle === 'annual'
  const perUserAmt = Number.isInteger(perUser)
    ? String(perUser)
    : perUser.toFixed(2)

  /** Plan card button: pick the plan and go on to Billing details (Starter stays put when the workspace is too big). */
  const choose = (id: UpgradePlan) => {
    setPlan(id)
    if (id === 'Starter' && starterTooSmall) return
    setStep(1)
  }

  // Trial: one box in the same style as the step guide, with a ring of the days left where the video button sits.
  // A paid plan shows the step guide only.
  const daysLeft = trialDaysLeft ?? 0
  const ringPct = trialTotal ? Math.round((daysLeft / trialTotal) * 100) : 0
  const ringTone = daysLeft <= 2 ? 'var(--orange-9)' : 'var(--primary-9)'
  const trialRing =
    trialDaysLeft !== null ? (
      <span
        aria-label={t`${daysLeft} trial days left`}
        className='pbx-ring'
        role='img'
        style={{
          background: `conic-gradient(${ringTone} ${ringPct}%, var(--gray-4) 0)`,
        }}
      >
        <b style={{ color: ringTone }}>{daysLeft}</b>
      </span>
    ) : null
  const trialLeftText =
    trialDaysLeft === null
      ? t`You are on the free trial`
      : trialDaysLeft === 1
        ? t`Free trial: 1 day left`
        : t`Free trial: ${daysLeft} days left`
  const trialBody = lic?.termEnd
    ? t`Ends on ${trialEndText} · ${inUse} users. Pick a plan to keep working; your folders, forms, workflows and documents stay as they are.`
    : t`Pick a plan to keep working; your folders, forms, workflows and documents stay as they are.`
  const statusBanner = isTrial ? (
    <InfoCard
      description={trialBody}
      title={trialLeftText}
      trailing={trialRing}
    />
  ) : null

  const req = request.data
  const sentUsers = sent?.users ?? users
  const sentKeyId = sent?.keyId ?? ''
  const sentText = fmtDate(sent?.requestedAt ?? null)
  const pendingBanner =
    req?.status === 'approved' ? (
      <div className={cn('lic-request', req.status)}>
        <Icon name='lucide:mail-check' />
        <div className='min-w-0 flex-1'>
          <b>{t`Approved: your activation code has been emailed`}</b>
          <span>{t`Apply the code to activate the plan.`}</span>
        </div>
        <Button
          label={t`Apply license key`}
          size='md'
          onClick={() => setApplyOpen(true)}
        />
      </div>
    ) : null

  const applyDialog = (
    <ApplyLicenseKeyDialog
      opened={applyOpen}
      onApplied={() => {
        void queryClient.invalidateQueries({ queryKey: upgradeRequestQueryKey })
        void current.refetch()
        setSandboxOpen({ viewOnly: false })
        void loadSandbox()
        showToast({ message: t`Your plan is active.`, variant: 'success' })
      }}
      onClose={() => setApplyOpen(false)}
    />
  )

  if (sent) {
    return (
      <div className='flex h-full min-h-0 flex-col overflow-hidden'>
        <SettingsWizardLayout
          activeStep={2}
          headerDescription={t`EZOFIS will review your request and email the activation code to you.`}
          headerTitle={t`Request sent`}
          moduleTitle={msg`License & Subscription`}
          saveLabel={t`Done`}
          steps={steps}
          hideGuide
          isNextHidden
          onBackToSettings={onBack}
          onSave={onBack}
          onStepChange={() => undefined}
        >
          <div className='lic-upgrade'>
            <div className='lic-keycard'>
              <div className='lic-keycard-head'>
                <span className='lic-keycard-ic'>
                  <Icon name='lucide:send' />
                </span>
                <div>
                  <b>{t`${plan} plan · ${sentUsers} users`}</b>
                  <span>{t`Request ${sentKeyId} · sent ${sentText}`}</span>
                </div>
              </div>
              <ol className='lic-steps'>
                <li className='done'>
                  <span>1</span>
                  {t`You sent the request`}
                </li>
                <li>
                  <span>2</span>
                  {t`EZOFIS reviews it and emails your activation code`}
                </li>
                <li>
                  <span>3</span>
                  {t`You apply the code here or in License & Subscription`}
                </li>
              </ol>
              <p className='lic-keycard-note'>
                {t`Your trial keeps running until then. Your workspace, users and data stay as they are.`}
              </p>
            </div>
          </div>
        </SettingsWizardLayout>
        {applyDialog}
      </div>
    )
  }

  return (
    <div className='flex h-full min-h-0 flex-col overflow-hidden'>
      <SettingsWizardLayout
        activeStep={step}
        headerDescription={STEPS[step]?.description}
        headerTitle={STEPS[step]?.title}
        hideGuide={step === 0 && isTrial}
        isNextDisabled={step === 0 && Boolean(planError)}
        isSaving={pay.isPending || send.isPending}
        moduleTitle={msg`License & Subscription`}
        nextLabel={t`Continue`}
        steps={steps}
        saveLabel={
          payOnline
            ? t`Continue to payment`
            : req?.status === 'pending'
              ? t`Send new request`
              : t`Request ${plan} plan`
        }
        onBack={() => setStep((s) => Math.max(s - 1, 0))}
        onBackToSettings={onBack}
        onCancel={onBack}
        onNext={() => goTo(step + 1)}
        onSave={confirm}
        onStepChange={goTo}
      >
        <div className='lic-upgrade pb-page'>
          {step === 0 && (
            <>
              {statusBanner}
              {pendingBanner}
              {cancelled && !pay.isPending && step === 0 && (
                <div className='lic-request'>
                  <Icon name='lucide:circle-x' />
                  <div className='min-w-0 flex-1'>
                    <b>{t`Payment cancelled`}</b>
                    <span>{t`Nothing was charged. Pick a plan when you're ready.`}</span>
                  </div>
                </div>
              )}
              <div className='pbx-head'>
                <h1>
                  {t`Upgrade`}{' '}
                  <span className='pbx-grad'>{t`your workspace`}</span>
                </h1>
                <p>{t`Continue after your trial. Your workspace, users and data stay exactly as they are.`}</p>
                {/* Card payment bills Starter monthly; an annual choice is sent to EZOFIS sales as a request. */}
                <div className='pbx-toggle-row'>
                  <button
                    className={cn('pbx-cyc', !annual && 'active')}
                    type='button'
                    onClick={() => setCycle('monthly')}
                  >
                    {t`Billed monthly`}
                  </button>
                  <button
                    aria-checked={annual}
                    aria-label={t`Billed annually`}
                    className={cn('pbx-switch', annual && 'on')}
                    role='switch'
                    type='button'
                    onClick={() => setCycle(annual ? 'monthly' : 'annual')}
                  />
                  <button
                    className={cn('pbx-cyc', annual && 'active')}
                    type='button'
                    onClick={() => setCycle('annual')}
                  >
                    {t`Billed annually`}
                  </button>
                  <span
                    className={cn('pbx-chip purple pbx-save', annual && 'show')}
                  >
                    {t`Save 15%`}
                  </span>
                </div>
              </div>

              <div className='pbx-plans'>
                {cards.map((c) => {
                  const current = isCurrent(c.id)
                  return (
                    // Clicking a card only selects it; its Activate / Contact Sales button moves on.
                    <div
                      aria-pressed={plan === c.id}
                      className={cn('pbx-plan', plan === c.id && 'featured')}
                      key={c.id}
                      role='button'
                      tabIndex={0}
                      onClick={() => setPlan(c.id)}
                      onKeyDown={(e) => {
                        if (e.target !== e.currentTarget) return
                        if (e.key !== 'Enter' && e.key !== ' ') return
                        e.preventDefault()
                        setPlan(c.id)
                      }}
                    >
                      <div className='pbx-plan-main'>
                        <div className='pbx-plan-top'>
                          <div className='pbx-plan-ic'>
                            <Icon name={c.icon} />
                          </div>
                          <div className='grow'>
                            <h3>{c.id}</h3>
                            <p>{c.desc}</p>
                          </div>
                          {current && (
                            <span className='pbx-badge ok'>{t`Current plan`}</span>
                          )}
                        </div>

                        <div className='pbx-feat-title'>{c.featTitle}</div>
                        <ul className='pbx-feats'>
                          {c.features.map((f) => (
                            <li key={f}>
                              <Icon name='lucide:circle-check' />
                              {f}
                            </li>
                          ))}
                        </ul>
                        {c.id === 'Starter' && !current && (
                          <div className='pbx-code-link'>
                            {t`Already have an activation code?`}{' '}
                            <button
                              type='button'
                              onClick={() => setApplyOpen(true)}
                            >
                              {t`Enter code`}
                            </button>
                          </div>
                        )}
                      </div>
                      <div className='pbx-plan-side'>
                        <div className='pbx-price'>
                          {c.id === 'Starter' ? (
                            <>
                              {annual && <span className='was'>$21</span>}
                              <span className='cur'>$</span>
                              <span className='amt'>{perUserAmt}</span>
                              <span className='per'>{t`/user/month`}</span>
                              {annual && (
                                <span className='save-line'>{t`Save 15%`}</span>
                              )}
                              <small>
                                {annual
                                  ? t`Billed annually for 10 users · $1,750 one-time setup, non-refundable`
                                  : t`Billed monthly for 10 users · $1,750 one-time setup, non-refundable`}
                              </small>
                            </>
                          ) : (
                            <>
                              <div className='tailored'>{t`Tailored pricing`}</div>
                              <small>{c.priceNote}</small>
                            </>
                          )}
                        </div>

                        <div className='pbx-stats'>
                          <div>
                            <b>
                              <Icon name='lucide:users' />
                              {c.usersValue}
                            </b>
                            <span>{c.usersLabel}</span>
                          </div>
                          <div>
                            <b>
                              <Icon name='lucide:zap' />
                              {c.creditsValue}
                            </b>
                            <span>{c.creditsLabel}</span>
                          </div>
                        </div>

                        {current ? (
                          <button
                            className='pbx-btn ghost block'
                            type='button'
                            disabled
                          >
                            {t`Your current plan`}
                          </button>
                        ) : (
                          <button
                            type='button'
                            className={cn(
                              'pbx-btn block',
                              plan === c.id ? 'primary' : 'outline',
                            )}
                            onClick={() => choose(c.id)}
                          >
                            {c.id === 'Starter'
                              ? t`Activate now`
                              : t`Contact Sales`}
                            <Icon name='lucide:arrow-right' />
                          </button>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>

              {planError && <div className='lic-error'>{planError}</div>}

              <div className='pbx-faq'>
                <div>
                  <h5>
                    <Icon name='lucide:shield' />
                    {t`Nothing is lost`}
                  </h5>
                  <p>{t`Your folders, forms, workflows, users and documents all stay in place.`}</p>
                </div>
                <div>
                  <h5>
                    <Icon name='lucide:user-plus' />
                    {t`Add users any time`}
                  </h5>
                  <p>{t`Starter fits 10 to 24 users. From 25, Business costs less per user.`}</p>
                </div>
                <div>
                  <h5>
                    <Icon name='lucide:zap' />
                    {t`Shared AI credits`}
                  </h5>
                  <p>{t`1,500 credits a month, shared by everyone and reset each month.`}</p>
                </div>
              </div>
            </>
          )}

          {step === 1 && (
            <div className='pb-form'>
              <InputText
                autoComplete='organization'
                error={contactTouched ? contactErrors.orgName : undefined}
                label={t`Company / organisation name`}
                value={contact.orgName}
                required
                onChange={setField('orgName')}
              />
              <InputText
                autoComplete='email'
                description={t`Invoices, receipts and your activation code are sent here.`}
                error={contactTouched ? contactErrors.email : undefined}
                label={t`Billing email`}
                type='email'
                value={contact.email}
                required
                onChange={setField('email')}
              />
              <InputText
                autoComplete='tel'
                error={contactTouched ? contactErrors.phone : undefined}
                label={t`Phone number`}
                placeholder='+91 98765 43210'
                type='tel'
                value={contact.phone}
                required
                onChange={setField('phone')}
              />

              <div className='pb-section-title'>{t`Bill-to address`}</div>
              <InputText
                autoComplete='address-line1'
                error={contactTouched ? addressErrors.line1 : undefined}
                label={t`Street address`}
                placeholder={t`Building, street`}
                value={address.line1}
                required
                onChange={setAddr('line1')}
              />
              <InputText
                autoComplete='address-line2'
                label={t`Address line 2`}
                placeholder={t`Area, landmark (optional)`}
                value={address.line2}
                onChange={setAddr('line2')}
              />
              <div className='pb-row'>
                <InputText
                  autoComplete='address-level2'
                  error={contactTouched ? addressErrors.city : undefined}
                  label={t`City`}
                  value={address.city}
                  required
                  onChange={setAddr('city')}
                />
                <InputText
                  autoComplete='address-level1'
                  label={t`State / province`}
                  value={address.state}
                  onChange={setAddr('state')}
                />
              </div>
              <div className='pb-row'>
                <InputText
                  autoComplete='postal-code'
                  error={contactTouched ? addressErrors.postalCode : undefined}
                  label={t`Postal code`}
                  value={address.postalCode}
                  required
                  onChange={setAddr('postalCode')}
                />
                <InputSelect
                  error={contactTouched ? addressErrors.country : undefined}
                  label={t`Country`}
                  options={countryOptions}
                  required
                  searchable
                  value={
                    countryOptions.find((c) => c.id === address.country) ?? null
                  }
                  onChange={(o) => setAddr('country')(o ? String(o.id) : '')}
                />
              </div>
              {address.country === 'IN' && (
                <InputText
                  description={t`Optional. Printed on your invoices for GST input credit.`}
                  error={contactTouched ? addressErrors.gstNumber : undefined}
                  label={t`GST number (GSTIN)`}
                  placeholder='29ABCDE1234F1Z5'
                  value={address.gstNumber}
                  onChange={(v) => setAddr('gstNumber')(v.toUpperCase())}
                />
              )}

              {actionError && <div className='lic-error'>{actionError}</div>}
            </div>
          )}
        </div>
      </SettingsWizardLayout>
      {applyDialog}
    </div>
  )
}
