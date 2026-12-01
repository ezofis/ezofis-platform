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
  formatPlanMoney,
  type RequestContact,
  startStarterCheckout,
  upgradeRequestQueryKey,
  useBillingConfig,
  useCurrentLicense,
  useRequestContact,
  useStarterPlan,
  useUpgradeRequest,
} from '@/features/license/api'
import ApplyLicenseKeyDialog from '@/features/license/ApplyLicenseKeyDialog'
import {
  loadPaymentTab,
  openPaymentTab,
  reportToAppTab,
} from '@/features/license/checkoutTab'
import useSandboxStore from '@/features/sandbox/useSandboxStore'
import useRequestDemoStore from '@/layouts/app/stores/useRequestDemoStore'
import cn from '@/utils/cn'
import { openSettingsPage } from '../../helpers/settingsNavigation'
import SettingsWizardLayout from '../SettingsWizardLayout'
import '@/features/license/license.css'
import { COUNTRY_CODES, EMAIL, GSTIN } from './billingForm'
import './planBilling.css'

type Cycle = 'annual' | 'monthly'

/** Systems named on the Business & Enterprise card (product names are not translated). */
const ENTERPRISE_SYSTEMS = ['SAP', 'Oracle', 'Microsoft Dynamics', 'Salesforce']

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
type Draft = {
  address: Address
  contact: RequestContact
  cycle?: Cycle
  expertSetup?: boolean
}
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
 * Billing details). Continue to payment saves the details and opens Stripe, for Starter billed monthly or yearly.
 * Business and Enterprise go to the Talk to sales form.
 */
export default function PlanBilling({ onBack }: Props) {
  const { i18n, t } = useLingui()
  const queryClient = useQueryClient()
  const current = useCurrentLicense(true)
  const billing = useBillingConfig(true)
  // Starter price, setup fee, users and credits come from Stripe (api/license/billing/plan).
  const plan = useStarterPlan(true)
  const request = useUpgradeRequest(true)
  const prefill = useRequestContact(true)
  const loadSandbox = useSandboxStore((s) => s.load)
  const setSandboxOpen = useSandboxStore((s) => s.setOpen)

  const [draft] = useState(readDraft)
  // Back from a cancelled payment: open Billing details again, already filled in.
  const [backFromCancel] = useState(takeCancelled)
  const [step, setStep] = useState(() => (backFromCancel && draft ? 1 : 0))
  const [cycle, setCycle] = useState<Cycle>(() => draft?.cycle ?? 'monthly')
  const [expertSetup, setExpertSetup] = useState(
    () => draft?.expertSetup ?? false,
  )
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
      sessionStorage.setItem(
        DRAFT_KEY,
        JSON.stringify({ address, contact, cycle, expertSetup }),
      )
    } catch {
      // Storage off (private window): the form just starts empty next time.
    }
  }, [address, contact, cycle, expertSetup])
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

  useEffect(() => {
    if (prefill.data)
      setContact((c) => (c.orgName || c.email ? c : prefill.data))
  }, [prefill.data])

  const lic = current.data
  const isTrial = Boolean(lic?.isTrial)
  const inUse = lic?.usersInUse ?? 1
  const sp = plan.data
  const users = sp?.users ?? 0
  const hasAnnual = sp?.annualAmount != null
  const annual = cycle === 'annual' && hasAnnual
  // Amounts are in cents, in the plan's currency.
  const money = (cents: number) => {
    if (sp) return formatPlanMoney(cents, sp.currency)
    return plan.isError ? '—' : '…'
  }
  // The Stripe prices are per user; the totals are × users.
  const monthlyPerUser = sp?.monthlyPerUser ?? 0
  const perUser =
    annual && sp?.annualPerUser ? sp.annualPerUser / 12 : monthlyPerUser
  // "Save N%" on Annually: the yearly price against 12 monthly payments.
  const annualSavePct =
    sp?.annualAmount == null
      ? 0
      : Math.round((1 - sp.annualAmount / (sp.monthlyAmount * 12)) * 100)
  const starterTooSmall = Boolean(sp) && inUse > users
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
    // A GST invoice names the state.
    state:
      address.country !== 'IN' || address.state.trim()
        ? undefined
        : t`Enter the state.`,
  }
  const contactInvalid = Boolean(
    contactErrors.email ??
    contactErrors.orgName ??
    addressErrors.line1 ??
    addressErrors.city ??
    addressErrors.postalCode ??
    addressErrors.state ??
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
  const planError = starterTooSmall
    ? t`${inUse} people use this workspace. Starter includes ${users} users; choose Business for more.`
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
  const actionError = pay.error
    ? getV6ApiErrorMessage(
        (pay.error as AxiosError).response?.data,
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
    // Opened inside the click, so the browser allows the new tab.
    payTab.current = openPaymentTab(t`Opening secure payment…`)
    pay.mutate({
      annual,
      billTo,
      contact: {
        email: contact.email.trim(),
        name: contact.orgName.trim(),
        phone: contact.phone.trim(),
      },
      expertSetup,
    })
  }

  const setField = (k: keyof RequestContact) => (v: string) => {
    setContact((c) => ({ ...c, [k]: v }))
    pay.reset()
  }
  const setAddr = (k: keyof Address) => (v: string) => {
    setAddress((a) => ({ ...a, [k]: v }))
    pay.reset()
  }

  // The setup fee is charged once per workspace.
  const setupFeePaid = Boolean(billing.data?.setupFeePaid)
  const setupFee = expertSetup && !setupFeePaid ? (sp?.setupFee ?? 0) : 0
  const planTotal = (annual ? sp?.annualAmount : sp?.monthlyAmount) ?? 0
  const planTotalText = money(planTotal)
  const setupFeeText = money(sp?.setupFee ?? 0)
  const credits = sp?.credits?.toLocaleString('en-US')
  const onStarter = Boolean(lic?.isPaid) && lic?.plan === 'STARTER'

  // Business and Enterprise are quoted by EZOFIS: open the contact form.
  const openDemoForm = useRequestDemoStore((s) => s.openDemoForm)
  const talkToSales = () =>
    openDemoForm({
      category: 'support',
      focusDescription: true,
      priority: 'high',
    })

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

  return (
    <div className='flex h-full min-h-0 flex-col overflow-hidden'>
      <SettingsWizardLayout
        activeStep={step}
        headerDescription={STEPS[step]?.description}
        headerTitle={STEPS[step]?.title}
        hideGuide={step === 0 && isTrial}
        isNextHidden={step === 0}
        isSaving={pay.isPending}
        moduleTitle={msg`License & Subscription`}
        nextLabel={t`Continue`}
        saveLabel={t`Continue to payment`}
        steps={steps}
        // Continue to payment stays off until every required billing field is filled in and valid.
        isNextDisabled={
          step === 0 ? Boolean(planError) : contactInvalid || !plan.data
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
              <div className='pln-head'>
                <h2>{t`Plan`}</h2>
                <div
                  aria-label={t`Billing cycle`}
                  className='pln-cycle'
                  role='radiogroup'
                >
                  <button
                    aria-checked={!annual}
                    role='radio'
                    type='button'
                    onClick={() => setCycle('monthly')}
                  >
                    {t`Monthly`}
                  </button>
                  {hasAnnual && (
                    <button
                      aria-checked={annual}
                      role='radio'
                      type='button'
                      onClick={() => setCycle('annual')}
                    >
                      {t`Annually`}
                      {annualSavePct > 0 && (
                        <span className='pln-tag ok'>{t`Save ${annualSavePct}%`}</span>
                      )}
                    </button>
                  )}
                </div>
              </div>

              <section className='pln-card'>
                <div className='pln-top'>
                  <div className='pln-main'>
                    <div className='pln-name'>
                      <span className='pln-ic'>
                        <Icon name='lucide:sparkles' variant='outline-white' />
                      </span>
                      <div>
                        <h3>
                          Starter
                          {onStarter && (
                            <span className='pln-tag ok'>{t`Current plan`}</span>
                          )}
                        </h3>
                        <p>{t`For teams starting with AI automation`}</p>
                      </div>
                    </div>
                    <ul className='pln-feats'>
                      {[
                        sp ? t`${users} users` : null,
                        credits ? t`${credits} AI credits / month` : null,
                        t`Agentic workflows`,
                        t`AI document management`,
                      ]
                        .filter((f): f is string => Boolean(f))
                        .map((f) => (
                          <li key={f}>
                            <Icon name='lucide:check' />
                            {f}
                          </li>
                        ))}
                    </ul>
                  </div>
                  <div className='pln-price'>
                    {annual && <s>{money(monthlyPerUser)}</s>}
                    <b>{money(perUser)}</b>
                    <span>
                      {annual
                        ? t`per user / month, billed yearly`
                        : t`per user / month, billed monthly`}
                    </span>
                    <button
                      className='pln-link'
                      type='button'
                      onClick={talkToSales}
                    >
                      {sp
                        ? t`Need more than ${users} users?`
                        : t`Need more users?`}
                    </button>
                  </div>
                </div>

                {!onStarter && (
                  <div className='pln-setup'>
                    <h4>{t`Setup`}</h4>
                    <div
                      aria-label={t`Setup`}
                      className='pln-options'
                      role='radiogroup'
                    >
                      {[
                        {
                          desc: t`Guided setup inside the app.`,
                          expert: false,
                          tag: t`Included`,
                          title: t`I'll set it up myself`,
                          tone: 'ok',
                        },
                        {
                          desc: t`We configure and train your team.`,
                          expert: true,
                          tag: setupFeePaid
                            ? t`Already paid`
                            : t`from ${setupFeeText}`,
                          title: t`Configured by EZOFIS experts`,
                          tone: 'brand',
                        },
                      ].map((o) => (
                        <button
                          aria-checked={expertSetup === o.expert}
                          className='pln-option'
                          key={String(o.expert)}
                          role='radio'
                          type='button'
                          onClick={() => setExpertSetup(o.expert)}
                        >
                          <span aria-hidden='true' className='pln-radio' />
                          <span className='pln-option-text'>
                            <span className='pln-option-title'>
                              {o.title}
                              <span className={cn('pln-tag', o.tone)}>
                                {o.tag}
                              </span>
                            </span>
                            <span className='pln-option-desc'>{o.desc}</span>
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <div className='pln-foot'>
                  {onStarter ? (
                    <p className='pln-due-note'>{t`This workspace is on Starter.`}</p>
                  ) : (
                    <div className='pln-due'>
                      <span className='pln-due-label'>{t`Due today`}</span>
                      <b>{money(planTotal + setupFee)}</b>
                      <p className='pln-due-note'>
                        {annual
                          ? t`Plan ${planTotalText}/year`
                          : t`Plan ${planTotalText}/month`}
                        {setupFee > 0 &&
                          ` \u00b7 ${t`${setupFeeText} one-time setup, non-refundable`}`}
                      </p>
                      <p className='pln-due-note'>
                        {t`Already have an activation code?`}{' '}
                        <button
                          className='pln-link'
                          type='button'
                          onClick={() => setApplyOpen(true)}
                        >
                          {t`Enter code`}
                        </button>
                      </p>
                    </div>
                  )}
                  <Button
                    className='pln-cta'
                    disabled={onStarter || starterTooSmall || !sp}
                    label={onStarter ? t`Your current plan` : t`Continue`}
                    size='md'
                    suffixIcon={onStarter ? undefined : 'lucide:chevron-right'}
                    onClick={() => goTo(1)}
                  />
                </div>
              </section>

              {starterTooSmall && (
                <div className='lic-error'>
                  {t`${inUse} people use this workspace. Starter includes ${users} users; choose Business for more.`}
                </div>
              )}

              <section className='pln-ent'>
                <div className='pln-ent-top'>
                  <span className='pln-ic'>
                    <Icon name='lucide:building-2' />
                  </span>
                  <div className='pln-ent-text'>
                    <h3>{t`Business & Enterprise plans`}</h3>
                    <p>{t`For 25+ users, enterprise integrations and custom configuration.`}</p>
                  </div>
                  <Button
                    className='pln-cta'
                    icon='lucide:phone'
                    label={t`Talk to sales`}
                    size='md'
                    onClick={talkToSales}
                  />
                </div>
                <ul className='pln-chips'>
                  {[
                    ...ENTERPRISE_SYSTEMS,
                    'Active Directory',
                    t`Custom APIs`,
                    t`Private cloud / on-premise`,
                    t`Dedicated success manager`,
                  ].map((chip) => (
                    <li key={chip}>{chip}</li>
                  ))}
                </ul>
              </section>
            </>
          )}

          {step === 1 && (
            <div className='pb-form'>
              <p className='pln-due-note'>
                {t`Already have an activation code?`}{' '}
                <button
                  className='pln-link'
                  type='button'
                  onClick={() => setApplyOpen(true)}
                >
                  {t`Enter code`}
                </button>
              </p>
              <InputText
                autoComplete='organization'
                error={contactTouched ? contactErrors.orgName : undefined}
                label={t`Legal business name`}
                placeholder={t`As registered for tax`}
                value={contact.orgName}
                required
                onChange={setField('orgName')}
              />
              <div className='pb-row'>
                <InputText
                  autoComplete='email'
                  error={contactTouched ? contactErrors.email : undefined}
                  label={t`Billing email`}
                  type='email'
                  value={contact.email}
                  required
                  onChange={setField('email')}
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
                  description={t`Add your GSTIN to get a GST invoice and claim input tax credit.`}
                  error={contactTouched ? addressErrors.gstNumber : undefined}
                  label={t`GSTIN (optional)`}
                  placeholder='29ABCDE1234F1Z5'
                  value={address.gstNumber}
                  onChange={(v) => setAddr('gstNumber')(v.toUpperCase())}
                />
              )}
              <InputText
                autoComplete='address-line1'
                error={contactTouched ? addressErrors.line1 : undefined}
                label={t`Billing address`}
                placeholder={t`Street, building`}
                value={address.line1}
                required
                onChange={setAddr('line1')}
              />
              <InputText
                aria-label={t`Address line 2`}
                autoComplete='address-line2'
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
                  error={contactTouched ? addressErrors.state : undefined}
                  label={t`State`}
                  required={address.country === 'IN'}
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
              </div>

              {actionError && <div className='lic-error'>{actionError}</div>}
            </div>
          )}
        </div>
      </SettingsWizardLayout>
      {applyDialog}
    </div>
  )
}
