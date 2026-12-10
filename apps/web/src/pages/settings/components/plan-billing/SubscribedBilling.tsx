import { msg } from '@lingui/core/macro'
import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { getCreditsMaster } from '@/api/v6/billing'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import {
  type CurrentLicense,
  useStarterPlan,
  useSubscriptionDetails,
} from '@/features/license/api'
import useManageBilling from '@/features/license/useManageBilling'
import cn from '@/utils/cn'
import { openSettingsPage } from '../../helpers/settingsNavigation'
import SettingsWizardLayout from '../SettingsWizardLayout'
import InvoicesTable from './InvoicesTable'
import PaidBillingDetails from './PaidBillingDetails'
import { saveCheckoutWait } from './paymentWait'
import UpgradePlans from './UpgradePlans'
import '@/features/license/license.css'
import './planBilling.css'

const STEPS = [
  {
    description: msg`Your plan and renewal`,
    icon: 'lucide:star',
    title: msg`Plan`,
  },
  {
    description: msg`Invoice address and contact`,
    icon: 'lucide:credit-card',
    title: msg`Billing details`,
  },
  {
    description: msg`Synced from Stripe`,
    icon: 'lucide:file-text',
    title: msg`Invoices`,
  },
]

const fmtDate = (d?: null | string) =>
  d
    ? new Date(d).toLocaleDateString(undefined, {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      })
    : '—'

const money = (cents: number, currency: string) =>
  new Intl.NumberFormat(undefined, {
    currency: currency.toUpperCase(),
    style: 'currency',
  }).format(cents / 100)

const num = (n: number) => n.toLocaleString('en-US')

/** Share of a limit in use, 0–100 (0 when there is no limit). */
const pct = (used: number, limit: number) =>
  limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 0

/** Bar and tag colour: brand under 80 %, warn from 80 %, full at 100 %. */
const level = (percent: number) =>
  percent >= 100 ? 'full' : percent >= 80 ? 'warn' : ''

type Props = {
  license: CurrentLicense
  onBack: () => void
}

/** This month's AI credits (allocated, used, left), as on Settings → Credits. */
const useMonthCredits = () => {
  const now = new Date()
  const month = now.getMonth() + 1
  const year = now.getFullYear()
  return useQuery({
    queryKey: ['license', 'credits-month', month, year] as const,
    staleTime: 60_000,
    queryFn: async () => {
      const res = await getCreditsMaster({
        allocationMonth: month,
        allocationYear: year,
      })
      if (res.error) throw new Error(res.error)
      return res.data
    },
  })
}

/**
 * License & Subscription for a workspace that pays online: Plan (status and renewal), Billing details (as saved with
 * the payment service) and Invoices. Changes to the card, address or subscription happen in Stripe (Manage billing).
 */
export default function SubscribedBilling({ license, onBack }: Props) {
  const { i18n, t } = useLingui()
  const [step, setStep] = useState(0)
  const {
    data: sub,
    isLoading,
    isRefetching,
    refetch,
  } = useSubscriptionDetails()
  const { manageBilling, opening } = useManageBilling()
  const [showPlans, setShowPlans] = useState(false)
  // Paid: no payment is waiting any more (a wait left over from another tab or a reload).
  useEffect(() => saveCheckoutWait(null), [])
  // AI credits a month, from the Starter plan in Stripe.
  const starterPlan = useStarterPlan(true)

  const steps = STEPS.map((s, i) => ({
    clickable: true,
    description: i18n._(s.description),
    disabled: false,
    icon: s.icon,
    id: i,
    label: i18n._(s.title),
  }))

  const plan = license.planName || sub?.plan || 'Starter'
  const users = sub?.users ?? license.maxUsers ?? 10
  const status = sub?.status ?? 'active'
  const ending = Boolean(sub?.cancelAtPeriodEnd)
  const healthy = status === 'active' || status === 'trialing'
  const statusTitle = healthy
    ? t`${plan} plan is active`
    : status === 'canceled'
      ? t`Your ${plan} subscription is cancelled`
      : t`Your ${plan} payment needs attention`
  const endDate = fmtDate(sub?.cancelAt ?? sub?.currentPeriodEnd)
  const statusText = !healthy
    ? t`Open Manage billing to update your payment.`
    : ending
      ? t`The subscription ends on ${endDate}.`
      : t`Payment received. Stripe sends your receipts.`
  const cycleName = sub?.yearly ? t`Annual` : t`Monthly`

  // Users: people in the workspace against the plan's seats.
  const usersUsed = license.usersInUse ?? 0
  const usersFree = Math.max(0, users - usersUsed)
  const usersPct = pct(usersUsed, users)

  // AI credits: this month's allocation; the Stripe plan's monthly credits until one exists.
  const { data: monthCredits } = useMonthCredits()
  const creditsLimit =
    monthCredits?.initialCredit ?? starterPlan.data?.credits ?? 0
  const creditsUsed = monthCredits?.overallConsumedCredit ?? 0
  const creditsLeft =
    monthCredits?.balanceCredit ?? Math.max(0, creditsLimit - creditsUsed)
  const creditsPct = pct(creditsUsed, creditsLimit)
  const seats = num(users)
  const creditsTotal = num(creditsLimit)
  const creditsRemaining = num(creditsLeft)

  const renewDate = sub?.cancelAt ?? sub?.currentPeriodEnd
  const daysLeft = renewDate
    ? Math.max(
        0,
        Math.ceil((new Date(renewDate).getTime() - Date.now()) / 86_400_000),
      )
    : null

  const manage = (
    <Button
      icon='lucide:credit-card'
      label={t`Manage billing`}
      loading={opening}
      size='md'
      onClick={manageBilling}
    />
  )
  const unreachable = sub && !sub.live && (
    <p className='pln-due-note'>
      {t`Stripe could not be reached, so some details are missing. Try again in a minute.`}
    </p>
  )

  return (
    <div className='flex h-full min-h-0 flex-col overflow-hidden'>
      <SettingsWizardLayout
        activeStep={step}
        // Wider than other settings pages so the four plan cards have room.
        contentClassName='max-w-[960px]'
        headerTitle={STEPS[step]!.title}
        moduleTitle={msg`License & Subscription`}
        steps={steps}
        hideFooter
        hideGuide
        onBackToSettings={onBack}
        onCancel={onBack}
        onStepChange={setStep}
      >
        <div className='lic-upgrade pb-page'>
          {step === 0 && (
            <>
              <div className='pln-head'>
                <h2>{t`Plan`}</h2>
              </div>
              <div className={cn('pln-status', !healthy && 'warn')}>
                <div className='pln-status-top'>
                  <span className='pln-active-ic'>
                    <Icon
                      name={healthy ? 'lucide:check' : 'lucide:circle-alert'}
                    />
                  </span>
                  <div className='pln-status-body'>
                    <h3>{statusTitle}</h3>
                    <p>{statusText}</p>
                    {!healthy && (
                      <div className='pln-active-acts'>{manage}</div>
                    )}
                  </div>
                  {status !== 'canceled' && (
                    <div className='pln-status-next'>
                      <span>{ending ? t`Ends on` : t`Next payment`}</span>
                      <h3>{endDate}</h3>
                      {!ending && sub?.nextAmount != null && (
                        <p>
                          {money(sub.nextAmount, sub.currency)} · {cycleName}
                        </p>
                      )}
                    </div>
                  )}
                </div>
                <div className='pln-status-foot'>
                  <p>{t`Need more users, AI credits or enterprise integrations?`}</p>
                  <Button
                    label={showPlans ? t`Hide plans` : t`Upgrade plan`}
                    size='md'
                    variant={showPlans ? 'outline' : 'solid'}
                    icon={
                      showPlans ? 'lucide:chevron-up' : 'lucide:arrow-up-right'
                    }
                    onClick={() => setShowPlans((v) => !v)}
                  />
                </div>
              </div>
              <div className='pln-usage'>
                <div className='pln-meter'>
                  <span className='pln-meter-label'>
                    <Icon name='lucide:star' />
                    {t`Plan`}
                  </span>
                  <div className='pln-meter-value'>{plan}</div>
                  <div className='pln-meter-foot'>
                    <span>
                      {sub?.nextAmount != null
                        ? `${cycleName} · ${money(sub.nextAmount, sub.currency)}`
                        : cycleName}
                    </span>
                  </div>
                </div>

                <div className='pln-meter'>
                  <div className='pln-meter-top'>
                    <span className='pln-meter-label'>
                      <Icon name='lucide:users' />
                      {t`Users`}
                    </span>
                    <span
                      className={cn('pln-tag', usersFree > 0 ? 'ok' : 'full')}
                    >
                      {usersFree > 0 ? t`${usersFree} free` : t`Full`}
                    </span>
                  </div>
                  <div className='pln-meter-value'>
                    {num(usersUsed)}
                    <small>{t`/ ${seats} used`}</small>
                  </div>
                  <div className={cn('pln-bar', level(usersPct))}>
                    <span style={{ width: `${usersPct}%` }} />
                  </div>
                  <div className='pln-meter-foot'>
                    <button
                      className='pln-link'
                      type='button'
                      onClick={() => openSettingsPage('user-management')}
                    >
                      {t`Manage users`}
                    </button>
                  </div>
                </div>

                <div className='pln-meter'>
                  <div className='pln-meter-top'>
                    <span className='pln-meter-label'>
                      <Icon name='lucide:sparkles' />
                      {t`AI credits`}
                    </span>
                    {creditsLimit > 0 && (
                      <span
                        className={cn('pln-tag', level(creditsPct) || 'ok')}
                      >
                        {creditsPct}%
                      </span>
                    )}
                  </div>
                  <div className='pln-meter-value'>
                    {num(creditsUsed)}
                    <small>
                      {creditsLimit > 0 ? t`/ ${creditsTotal} used` : t`used`}
                    </small>
                  </div>
                  <div className={cn('pln-bar', level(creditsPct))}>
                    <span style={{ width: `${creditsPct}%` }} />
                  </div>
                  <div className='pln-meter-foot'>
                    <span>{t`${creditsRemaining} left`}</span>
                    <button
                      className='pln-link'
                      type='button'
                      onClick={() => openSettingsPage('credit')}
                    >
                      {t`View`}
                    </button>
                  </div>
                </div>

                <div className='pln-meter'>
                  <span className='pln-meter-label'>
                    <Icon name='lucide:calendar' />
                    {ending ? t`Ends on` : t`Renews on`}
                  </span>
                  <div className='pln-meter-value'>{endDate}</div>
                  {daysLeft != null && (
                    <div className='pln-meter-foot'>
                      <span>
                        {daysLeft === 1
                          ? t`1 day left`
                          : t`${daysLeft} days left`}
                      </span>
                    </div>
                  )}
                </div>
              </div>
              {showPlans && <UpgradePlans yearly={Boolean(sub?.yearly)} />}
            </>
          )}

          {step === 1 && (
            <>
              <div className='pln-head'>
                <h2>{t`Billing details`}</h2>
                {manage}
              </div>
              {unreachable}
              <p className='pln-due-note'>
                {t`These print on every invoice. To change the card, open Manage billing.`}
              </p>
              {isLoading ? (
                <div className='pln-empty'>{t`Loading billing details…`}</div>
              ) : (
                <PaidBillingDetails sub={sub} />
              )}
            </>
          )}

          {step === 2 && (
            <>
              <div className='pln-head'>
                <h2>{t`Invoices`}</h2>
                <span className='pln-head-acts'>
                  <span className='pln-tag plain'>
                    <Icon name='lucide:repeat' />
                    {t`Synced from Stripe`}
                  </span>
                  {manage}
                </span>
              </div>
              {unreachable}
              <InvoicesTable
                invoices={sub?.invoices ?? []}
                isLoading={isLoading}
                isRefetching={isRefetching}
                plan={plan}
                onReload={() => void refetch()}
              />
            </>
          )}
        </div>
      </SettingsWizardLayout>
    </div>
  )
}
