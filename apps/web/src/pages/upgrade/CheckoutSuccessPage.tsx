import { useLingui } from '@lingui/react/macro'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import {
  billingConfigQueryKey,
  getCheckoutStatus,
  getCurrentLicense,
  licenseQueryKey,
} from '@/features/license/api'
import {
  hostCheckout,
  lastCheckoutUrl,
  reportToAppTab,
} from '@/features/license/checkoutTab'
import useSandboxStore from '@/features/sandbox/useSandboxStore'
import { PAYMENT_CANCELLED_KEY } from '@/pages/settings/components/plan-billing/PlanBilling'
import { openSettingsPage } from '@/pages/settings/helpers/settingsNavigation'
import cn from '@/utils/cn'
import '@/features/license/license.css'

/** Stop asking after about two minutes; the webhook still activates the plan later. */
const MAX_POLLS = 60
/** Waiting while the user pays in the Stripe tab: keep asking for up to 30 minutes. */
const MAX_POLLS_WAITING = 900
/** Keep the all-green checklist on screen this long before opening License & Subscription. */
const GO_HOME_DELAY_MS = 1200

type StepState = 'done' | 'todo' | 'wait'

/**
 * /upgrade/success?session_id=…: Stripe sends the admin back here after paying for Starter. Shows a receipt while the
 * API confirms the payment, issues and applies the Starter key and emails key, certificate and receipt (the receipt
 * is emailed and Settings, License & Subscription has the subscription). Once every step is green it opens
 * Settings, License & Subscription by itself.
 */
const CheckoutSuccessPage = () => {
  const { t } = useLingui()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { session_id: sessionId, wait } = useSearch({ strict: false }) as {
    session_id?: string
    wait?: string
  }
  // This tab opened Stripe in a new tab and waits here; the payment tab reports back and closes itself.
  const hosting = wait === '1' && Boolean(sessionId)
  // In the payment tab: an app tab took over, so this tab only says it can be closed.
  const [handedOff, setHandedOff] = useState(false)
  const load = useSandboxStore((s) => s.load)
  const setOpen = useSandboxStore((s) => s.setOpen)
  const [polls, setPolls] = useState(0)

  const maxPolls = hosting ? MAX_POLLS_WAITING : MAX_POLLS
  const status = useQuery({
    enabled: Boolean(sessionId) && !handedOff,
    queryKey: ['license', 'checkout', sessionId],
    retry: 2,
    queryFn: () => getCheckoutStatus(sessionId!),
    refetchInterval: (q) => {
      const s = q.state.data?.state
      return (s === 'pending' || s === 'activating') && polls < maxPolls
        ? 2000
        : false
    },
  })
  const data = status.data
  const state = data?.state
  const payment = data?.payment ?? null
  // An API that lost track of its own activation keeps answering "activating" although the key is applied: the
  // workspace's license then already shows the paid plan, so take that as done.
  const appliedLicense = useQuery({
    enabled: state === 'activating',
    queryFn: getCurrentLicense,
    queryKey: [...licenseQueryKey, 'checkout', sessionId],
    refetchInterval: 3000,
  })
  const active =
    state === 'active' ||
    (state === 'activating' &&
      Boolean(appliedLicense.data?.isPaid && !appliedLicense.data.isTrial))

  useEffect(() => {
    if (status.dataUpdatedAt) setPolls((n) => n + 1)
  }, [status.dataUpdatedAt])

  // App tab: the payment tab says it is back from Stripe (paid: check now; cancelled: back to the plans).
  const refetch = status.refetch
  useEffect(() => {
    if (!hosting || !sessionId) return
    return hostCheckout(sessionId, (result) => {
      if (result === 'paid') void refetch()
      else goLicenseCancelled()
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hosting, sessionId, refetch, navigate])

  // Payment tab, back from Stripe: hand over to the app tab that waits for this payment and close.
  useEffect(() => {
    if (hosting || !sessionId) return
    void reportToAppTab(sessionId, 'paid').then((handled) => {
      if (!handled) return
      setHandedOff(true)
      globalThis.close()
    })
  }, [hosting, sessionId])

  useEffect(() => {
    if (!active) return
    let gone = false
    // Paid now: the trial chip, lock and view-only mode go away; Create sandbox appears. Refresh all of it, show the
    // green checklist for a moment, then open Settings → License & Subscription (no extra click or popup).
    setOpen({ viewOnly: false })
    const refreshed = Promise.allSettled([
      queryClient.invalidateQueries({ queryKey: licenseQueryKey }),
      queryClient.invalidateQueries({ queryKey: billingConfigQueryKey }),
      load(),
    ])
    const shown = new Promise((r) => setTimeout(r, GO_HOME_DELAY_MS))
    void Promise.all([refreshed, shown]).then(() => {
      if (gone) return
      openSettingsPage('license')
      void navigate({
        replace: true,
        search: { page: 'license' },
        to: '/settings',
      })
    })
    return () => {
      gone = true
    }
  }, [active, queryClient, setOpen, load, navigate])

  const goHome = () => void navigate({ to: '/' })
  /** Payment cancelled: back to Settings → License & Subscription, on Billing details with the form kept. */
  function goLicenseCancelled() {
    try {
      sessionStorage.setItem(PAYMENT_CANCELLED_KEY, '1')
    } catch {
      // Storage off: the License page opens on the plans.
    }
    openSettingsPage('license')
    void navigate({ search: { page: 'license' }, to: '/settings' })
  }
  const waiting =
    Boolean(sessionId) &&
    !active &&
    !status.error &&
    (status.isLoading || state === 'pending' || state === 'activating') &&
    polls < maxPolls
  const failed = Boolean(status.error) || state === 'failed'
  const paid = Boolean(payment) || active

  const steps: { label: string; note?: string; state: StepState }[] = [
    {
      label: t`Payment received`,
      note: payment?.cardLast4
        ? t`${(payment.cardBrand ?? 'Card').toUpperCase()} ending ${payment.cardLast4}`
        : t`Processed securely`,
      state: paid ? 'done' : 'wait',
    },
    {
      label: t`Starter plan activated`,
      note: data?.keyId
        ? t`License key ${data.keyId} applied to your workspace`
        : t`We apply the license key for you, nothing to copy or paste`,
      state: active ? 'done' : paid && !failed ? 'wait' : 'todo',
    },
    {
      label: t`License key, certificate and receipt emailed`,
      note: payment?.email ? t`Sent to ${payment.email}` : undefined,
      state: active ? 'done' : 'todo',
    },
  ]

  let title = t`Starter plan is active`
  let subtitle = t`Taking you to License & Subscription…`
  let tone: 'bad' | 'ok' | 'wait' = 'ok'
  if (!sessionId) {
    title = t`No payment to check`
    subtitle = t`Open the Upgrade page to choose a plan.`
    tone = 'bad'
  } else if (failed) {
    title = t`Payment received, activation pending`
    subtitle =
      data?.message ??
      t`Your payment is safe. EZOFIS has been told and will activate the plan for you.`
    tone = 'bad'
  } else if (state === 'expired') {
    title = t`This payment was not completed`
    subtitle = t`Nothing was charged. Go back to the Upgrade page to try again.`
    tone = 'bad'
  } else if (hosting && waiting && !paid && state !== 'activating') {
    title = t`Waiting for your payment`
    subtitle = t`This page updates automatically once your payment is complete.`
    tone = 'wait'
  } else if (waiting) {
    title = paid ? t`Activating your plan…` : t`Confirming your payment…`
    subtitle = t`This usually takes a few seconds. Please keep this page open.`
    tone = 'wait'
  } else if (!active) {
    title = t`Still confirming your payment`
    subtitle = t`We'll activate the plan and email you as soon as the payment is confirmed.`
    tone = 'wait'
  }

  const reopen = lastCheckoutUrl()
  // Payment tab after the app tab took over (the browser may refuse to close it).
  if (handedOff)
    return (
      <div className='flex min-h-0 flex-1 flex-col'>
        <div className='lic-upgrade lic-page'>
          <main className='lic-body'>
            <div className='pay-card'>
              <div className='pay-hero ok'>
                <span className='pay-badge'>
                  <Icon className='size-7' name='lucide:check' />
                </span>
                <h1>{t`Payment done`}</h1>
                <p>{t`You can close this tab. EZOFIS continues in your other tab.`}</p>
              </div>
            </div>
          </main>
        </div>
      </div>
    )

  return (
    <div className='flex min-h-0 flex-1 flex-col'>
      <div className='lic-upgrade lic-page'>
        <div className='lic-scroll'>
          <main className='lic-body'>
            <div className='pay-card'>
              <div className={cn('pay-hero', tone)}>
                <span className='pay-badge'>
                  {tone === 'wait' ? (
                    <span className='pay-spin' />
                  ) : (
                    <Icon
                      className='size-7'
                      name={tone === 'ok' ? 'lucide:check' : 'lucide:info'}
                    />
                  )}
                </span>
                <h1>{title}</h1>
                <p>{subtitle}</p>
              </div>

              <ol className='pay-steps'>
                {steps.map((s) => (
                  <li className={s.state} key={s.label}>
                    <span className='pay-step-ic'>
                      {s.state === 'done' ? (
                        <Icon name='lucide:check' />
                      ) : s.state === 'wait' && tone === 'wait' ? (
                        <span className='pay-spin sm' />
                      ) : null}
                    </span>
                    <div>
                      <b>{s.label}</b>
                      {s.note && <span>{s.note}</span>}
                    </div>
                  </li>
                ))}
              </ol>

              <div className='pay-acts'>
                <span className='flex-1' />
                {hosting && waiting && !paid && (
                  <>
                    {reopen && (
                      <Button
                        icon='lucide:external-link'
                        label={t`Open payment page again`}
                        size='md'
                        variant='outline'
                        onClick={() =>
                          globalThis.open(reopen, '_blank', 'noopener')
                        }
                      />
                    )}
                    <Button
                      label={t`Cancel`}
                      size='md'
                      variant='outline'
                      onClick={goLicenseCancelled}
                    />
                  </>
                )}
                {!active && !waiting && (
                  <Button
                    label={t`Back to plans`}
                    size='md'
                    variant='outline'
                    onClick={goLicenseCancelled}
                  />
                )}
                {!active && !waiting && (
                  <Button
                    label={t`Go to workspace`}
                    size='md'
                    suffixIcon='lucide:arrow-right'
                    onClick={goHome}
                  />
                )}
              </div>
              <p className='pay-secure'>
                <Icon name='lucide:lock' />
                {t`Payments are processed securely. EZOFIS never sees your card details.`}
              </p>
            </div>
          </main>
        </div>
      </div>
    </div>
  )
}

CheckoutSuccessPage.displayName = 'CheckoutSuccessPage'
export default CheckoutSuccessPage
