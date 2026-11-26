import { useLingui } from '@lingui/react/macro'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import {
  billingConfigQueryKey,
  type CheckoutPayment,
  getCheckoutStatus,
  licenseQueryKey,
} from '@/features/license/api'
import {
  hostCheckout,
  lastCheckoutUrl,
  reportToAppTab,
} from '@/features/license/checkoutTab'
import LicenseActivatedPopup from '@/features/license/LicenseActivatedPopup'
import useSandboxStore from '@/features/sandbox/useSandboxStore'
import cn from '@/utils/cn'
import '@/features/license/license.css'

/** Stop asking after about two minutes; the webhook still activates the plan later. */
const MAX_POLLS = 60
/** Waiting while the user pays in the Stripe tab: keep asking for up to 30 minutes. */
const MAX_POLLS_WAITING = 900
/** Starter's monthly price in cents (10 users × $21); the rest of the first payment is the setup fee. */
const STARTER_MONTHLY = 21_000

const money = (cents: number, currency: string) =>
  new Intl.NumberFormat(undefined, { currency, style: 'currency' }).format(
    cents / 100,
  )
const day = (d?: null | string) =>
  d
    ? new Date(d).toLocaleDateString(undefined, {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      })
    : ''

type StepState = 'done' | 'todo' | 'wait'

/**
 * /upgrade/success?session_id=…: Stripe sends the admin back here after paying for Starter. Shows a receipt while the
 * API confirms the payment, issues and applies the Starter key and emails key, certificate and receipt; then the
 * activation popup.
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
  const [celebrated, setCelebrated] = useState(false)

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

  useEffect(() => {
    if (status.dataUpdatedAt) setPolls((n) => n + 1)
  }, [status.dataUpdatedAt])

  // App tab: the payment tab says it is back from Stripe (paid: check now; cancelled: back to the plans).
  const refetch = status.refetch
  useEffect(() => {
    if (!hosting || !sessionId) return
    return hostCheckout(sessionId, (result) => {
      if (result === 'paid') void refetch()
      else void navigate({ search: { cancelled: '1' }, to: '/upgrade' })
    })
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
    if (state !== 'active') return
    // Paid now: the trial chip, lock and view-only mode go away; Create sandbox appears.
    void queryClient.invalidateQueries({ queryKey: licenseQueryKey })
    void queryClient.invalidateQueries({ queryKey: billingConfigQueryKey })
    setOpen({ viewOnly: false })
    void load()
  }, [state, queryClient, setOpen, load])

  const goHome = () => void navigate({ to: '/' })
  const waiting =
    Boolean(sessionId) &&
    !status.error &&
    (status.isLoading || state === 'pending' || state === 'activating') &&
    polls < maxPolls
  const failed = Boolean(status.error) || state === 'failed'
  const active = state === 'active'
  const paid = Boolean(payment) || active

  const steps: { label: string; note?: string; state: StepState }[] = [
    {
      label: t`Payment received`,
      note: payment?.cardLast4
        ? t`${(payment.cardBrand ?? 'Card').toUpperCase()} ending ${payment.cardLast4}`
        : t`Processed securely by Stripe`,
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

  let title = t`Payment successful`
  let subtitle = t`Your Starter plan is active. Welcome aboard!`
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
    title = t`Complete your payment in the Stripe tab`
    subtitle = t`We opened Stripe's secure payment page in a new tab. This page updates by itself as soon as you have paid. Keep it open.`
    tone = 'wait'
  } else if (waiting) {
    title = paid ? t`Activating your plan…` : t`Confirming your payment…`
    subtitle = t`This usually takes a few seconds. Please keep this page open.`
    tone = 'wait'
  } else if (!active) {
    title = t`Still waiting for Stripe`
    subtitle = t`We'll activate the plan and email you as soon as Stripe confirms the payment.`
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
                {payment && (
                  <div className='pay-amount'>
                    {money(payment.amountTotal, payment.currency)}
                    <span>
                      {t`paid`}
                      {payment.paidAt ? ` · ${day(payment.paidAt)}` : ''}
                    </span>
                  </div>
                )}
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

              {payment && <Receipt payment={payment} />}

              <div className='pay-acts'>
                {payment?.receiptUrl && (
                  <a
                    className='pay-link'
                    href={payment.receiptUrl}
                    rel='noreferrer'
                    target='_blank'
                  >
                    <Icon name='lucide:receipt' />
                    {t`View receipt`}
                  </a>
                )}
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
                      onClick={() => void navigate({ to: '/upgrade' })}
                    />
                  </>
                )}
                {!active && !waiting && (
                  <Button
                    label={t`Back to plans`}
                    size='md'
                    variant='outline'
                    onClick={() => void navigate({ to: '/upgrade' })}
                  />
                )}
                <Button
                  disabled={waiting}
                  label={t`Go to workspace`}
                  size='md'
                  suffixIcon='lucide:arrow-right'
                  onClick={goHome}
                />
              </div>
              <p className='pay-secure'>
                <Icon name='lucide:lock' />
                {t`Payments are processed securely by Stripe. EZOFIS never sees your card details.`}
              </p>
            </div>
          </main>
        </div>
      </div>
      <LicenseActivatedPopup
        result={
          active && !celebrated && data?.license
            ? { license: data.license }
            : null
        }
        onContinue={() => setCelebrated(true)}
      />
    </div>
  )
}

/** Line items of the first payment: the month of Starter, the one-time setup fee, and the next payment. */
const Receipt = ({ payment }: { payment: CheckoutPayment }) => {
  const { t } = useLingui()
  const monthly = payment.nextAmount ?? STARTER_MONTHLY
  const setup = Math.max(0, payment.amountTotal - monthly)
  const cur = payment.currency
  return (
    <div className='pay-receipt'>
      <div className='pay-receipt-hd'>
        <b>{t`Receipt`}</b>
        {payment.invoiceNumber && <span>{payment.invoiceNumber}</span>}
      </div>
      <div className='pay-line'>
        <span>{t`Starter plan · 10 users · first month`}</span>
        <b>{money(Math.min(monthly, payment.amountTotal), cur)}</b>
      </div>
      {setup > 0 && (
        <div className='pay-line'>
          <span>{t`One-time setup fee`}</span>
          <b>{money(setup, cur)}</b>
        </div>
      )}
      <div className='pay-line total'>
        <span>{t`Total paid`}</span>
        <b>{money(payment.amountTotal, cur)}</b>
      </div>
      {payment.nextPaymentAt && (
        <div className='pay-next'>
          <Icon name='lucide:calendar-clock' />
          {t`Next payment ${money(monthly, cur)} on ${day(payment.nextPaymentAt)}. Renews monthly; cancel anytime in Manage billing.`}
        </div>
      )}
    </div>
  )
}

CheckoutSuccessPage.displayName = 'CheckoutSuccessPage'
export default CheckoutSuccessPage
