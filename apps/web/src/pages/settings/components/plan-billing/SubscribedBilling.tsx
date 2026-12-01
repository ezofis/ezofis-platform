import { msg } from '@lingui/core/macro'
import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import {
  type CurrentLicense,
  useStarterPlan,
  useSubscriptionDetails,
} from '@/features/license/api'
import useManageBilling from '@/features/license/useManageBilling'
import cn from '@/utils/cn'
import SettingsWizardLayout from '../SettingsWizardLayout'
import InvoicesTable from './InvoicesTable'
import PaidBillingDetails from './PaidBillingDetails'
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

type Props = {
  license: CurrentLicense
  onBack: () => void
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
  const credits = starterPlan.data?.credits?.toLocaleString('en-US') ?? '—'
  const cycleName = sub?.yearly ? t`Annual` : t`Monthly`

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
              <dl className='pln-facts'>
                <div>
                  <dt>{t`Plan`}</dt>
                  <dd>{t`${plan} · ${cycleName}`}</dd>
                </div>
                <div>
                  <dt>{t`Users`}</dt>
                  <dd>{users}</dd>
                </div>
                <div>
                  <dt>{t`AI credits`}</dt>
                  <dd>{t`${credits} / month`}</dd>
                </div>
                <div>
                  <dt>{ending ? t`Ends on` : t`Renews on`}</dt>
                  <dd>{endDate}</dd>
                </div>
              </dl>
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
