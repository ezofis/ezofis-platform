import { msg } from '@lingui/core/macro'
import { useLingui } from '@lingui/react/macro'
import { useNavigate } from '@tanstack/react-router'
import { useState } from 'react'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import {
  type CurrentLicense,
  useSubscriptionDetails,
} from '@/features/license/api'
import useManageBilling from '@/features/license/useManageBilling'
import cn from '@/utils/cn'
import SettingsWizardLayout from '../SettingsWizardLayout'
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

const STARTER_CREDITS = 1500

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
  onViewUsage: () => void
}

/**
 * License & Subscription for a workspace that pays online: Plan (status and renewal), Billing details (as saved with
 * the payment service) and Invoices. Changes to the card, address or subscription happen in Stripe (Manage billing).
 */
export default function SubscribedBilling({
  license,
  onBack,
  onViewUsage,
}: Props) {
  const { i18n, t } = useLingui()
  const navigate = useNavigate()
  const [step, setStep] = useState(0)
  const { data: sub, isLoading } = useSubscriptionDetails()
  const { manageBilling, opening } = useManageBilling()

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
  const credits = STARTER_CREDITS.toLocaleString('en-US')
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
              <div className={cn('pln-active', !healthy && 'warn')}>
                <span className='pln-active-ic'>
                  <Icon
                    name={healthy ? 'lucide:check' : 'lucide:circle-alert'}
                  />
                </span>
                <div className='min-w-0'>
                  <h3>{statusTitle}</h3>
                  <p>{statusText}</p>
                  <div className='pln-active-acts'>
                    {healthy ? null : manage}
                    <Button
                      label={t`Continue setup`}
                      size='md'
                      variant={healthy ? 'solid' : 'outline'}
                      onClick={() => void navigate({ to: '/' })}
                    />
                    <Button
                      color='gray'
                      label={t`View usage`}
                      size='md'
                      variant='outline'
                      onClick={onViewUsage}
                    />
                  </div>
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
            </>
          )}

          {step === 1 && (
            <>
              <div className='pln-head'>
                <h2>{t`Billing details`}</h2>
                {manage}
              </div>
              {unreachable}
              <dl className='pln-facts'>
                <div>
                  <dt>{t`Legal business name`}</dt>
                  <dd>{sub?.billingName || '—'}</dd>
                </div>
                <div>
                  <dt>{t`Billing email`}</dt>
                  <dd>{sub?.billingEmail || '—'}</dd>
                </div>
                <div>
                  <dt>{t`Card`}</dt>
                  <dd className='capitalize'>
                    {sub?.cardLast4
                      ? `${sub.cardBrand ?? ''} •••• ${sub.cardLast4}`
                      : '—'}
                  </dd>
                </div>
              </dl>
              <p className='pln-due-note'>
                {t`These print on every invoice. To change the name, address, tax ID or card, open Manage billing.`}
              </p>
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
              {sub?.invoices.length ? (
                <div className='pln-table'>
                  <table>
                    <thead>
                      <tr>
                        <th>{t`Invoice`}</th>
                        <th>{t`Date`}</th>
                        <th>{t`Description`}</th>
                        <th className='num'>{t`Amount`}</th>
                        <th>{t`Status`}</th>
                        <th>
                          <span className='sr-only'>{t`Actions`}</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {sub.invoices.map((v) => {
                        const paid = v.status === 'paid'
                        const link = v.url ?? v.pdfUrl
                        return (
                          <tr key={v.id}>
                            <td className='nowrap'>
                              <b>{v.number ?? '—'}</b>
                            </td>
                            <td className='nowrap'>{fmtDate(v.date)}</td>
                            <td>{t`${plan} · ${cycleName} · ${users} users`}</td>
                            <td className='num'>
                              {money(v.amount, v.currency)}
                            </td>
                            <td>
                              <span
                                className={cn('pln-tag', paid ? 'ok' : 'warn')}
                              >
                                {paid && <Icon name='lucide:check' />}
                                {paid
                                  ? t`Paid`
                                  : v.status === 'void'
                                    ? t`Void`
                                    : v.status === 'uncollectible'
                                      ? t`Uncollectible`
                                      : t`Open`}
                              </span>
                            </td>
                            <td className='num'>
                              {link && (
                                <a href={link} rel='noreferrer' target='_blank'>
                                  {t`View on Stripe`}
                                  <Icon name='lucide:chevron-right' />
                                </a>
                              )}
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className='pln-empty'>
                  {isLoading ? t`Loading invoices…` : t`No invoices yet.`}
                </div>
              )}
            </>
          )}
        </div>
      </SettingsWizardLayout>
    </div>
  )
}
