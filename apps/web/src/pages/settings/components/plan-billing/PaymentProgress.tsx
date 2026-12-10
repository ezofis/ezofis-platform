import { useLingui } from '@lingui/react/macro'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import {
  billingConfigQueryKey,
  getCheckoutStatus,
  getCurrentLicense,
  licenseQueryKey,
} from '@/features/license/api'
import { hostCheckout, lastCheckoutUrl } from '@/features/license/checkoutTab'
import useSandboxStore from '@/features/sandbox/useSandboxStore'
import cn from '@/utils/cn'
import { saveCheckoutWait } from './paymentWait'

/** Waiting while the admin pays in the Stripe tab: keep asking for up to 30 minutes (every 2 s). */
const MAX_POLLS = 900
/** Keep the all-green tracker on screen this long before the page turns into the paid Plan page. */
const DONE_DELAY_MS = 1400

type Props = {
  /** What the admin pays today, as shown on the plan card. */
  amountText: string
  credits?: string
  planName: string
  sessionId: string
  users?: number
  /** Stripe's Cancel, or the admin's Cancel here: back to Billing details. */
  onCancelled: () => void
  /** Plan active and every query refreshed. */
  onDone: () => void
}

/**
 * The Plan step while Stripe runs in its own tab: one status card (waiting, activating, active) and a preview of the paid Plan page underneath. It polls the checkout, hears back from the payment tab, and once
 * the key is applied refreshes the license so the page becomes the paid Plan page by itself.
 */
export default function PaymentProgress({
  amountText,
  credits,
  planName,
  sessionId,
  users,
  onCancelled,
  onDone,
}: Props) {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const loadSandbox = useSandboxStore((s) => s.load)
  const setSandboxOpen = useSandboxStore((s) => s.setOpen)
  const [polls, setPolls] = useState(0)

  const status = useQuery({
    queryKey: ['license', 'checkout', sessionId],
    retry: 2,
    queryFn: () => getCheckoutStatus(sessionId),
    refetchInterval: (q) => {
      const s = q.state.data?.state
      return (!s || s === 'pending' || s === 'activating') && polls < MAX_POLLS
        ? 2000
        : false
    },
  })
  const data = status.data
  const state = data?.state
  const payment = data?.payment ?? null
  // An API that lost track of its own activation keeps answering "activating" although the key is applied.
  const applied = useQuery({
    enabled: state === 'activating',
    queryFn: getCurrentLicense,
    queryKey: ['license', 'checkout-applied', sessionId],
    refetchInterval: 3000,
  })
  const active =
    state === 'active' ||
    (state === 'activating' &&
      Boolean(applied.data?.isPaid && !applied.data.isTrial))

  useEffect(() => {
    if (status.dataUpdatedAt) setPolls((n) => n + 1)
  }, [status.dataUpdatedAt])

  // The payment tab says it is back from Stripe: paid → check now; cancelled → back to Billing details.
  const refetch = status.refetch
  useEffect(
    () =>
      hostCheckout(sessionId, (result) => {
        if (result === 'paid') void refetch()
        else onCancelled()
      }),
    [sessionId, refetch, onCancelled],
  )

  useEffect(() => {
    if (!active) return
    let gone = false
    saveCheckoutWait(null)
    // Keep the green tracker on screen a moment, then refresh: the page becomes the paid Plan page.
    const timer = setTimeout(() => {
      setSandboxOpen({ viewOnly: false })
      void Promise.allSettled([
        queryClient.invalidateQueries({ queryKey: licenseQueryKey }),
        queryClient.invalidateQueries({ queryKey: billingConfigQueryKey }),
        loadSandbox(),
      ]).then(() => {
        if (!gone) onDone()
      })
    }, DONE_DELAY_MS)
    return () => {
      gone = true
      clearTimeout(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active])

  const failed = Boolean(status.error) || state === 'failed'
  const expired = state === 'expired'
  const timedOut = !active && !failed && !expired && polls >= MAX_POLLS
  const paid = Boolean(payment) || active
  const tone: 'bad' | 'ok' | 'wait' = active
    ? 'ok'
    : failed || expired
      ? 'bad'
      : 'wait'

  let title = t`Waiting for your payment`
  let text = t`Complete the payment in the Stripe tab. This page updates by itself.`
  if (active) {
    title = t`${planName} plan is active`
    text = t`All set. Loading your plan…`
  } else if (failed) {
    title = t`Payment received, activation pending`
    text =
      data?.message ??
      t`Your payment is safe. EZOFIS has been told and will activate the plan for you.`
  } else if (expired) {
    title = t`This payment was not completed`
    text = t`Nothing was charged. Go back to Billing details to try again.`
  } else if (timedOut) {
    title = t`Still confirming your payment`
    text = t`We'll activate the plan and email you as soon as the payment is confirmed.`
  } else if (paid || state === 'activating') {
    title = t`Activating your ${planName} plan…`
    text = t`Payment received. Applying your license key, this takes a few seconds.`
  }

  const reopen = lastCheckoutUrl()
  const waiting = tone === 'wait' && !paid && !timedOut

  return (
    <div aria-live='polite' className='pay-inline'>
      <div className='pln-head'>
        <h2>{t`Plan`}</h2>
      </div>

      <section className={cn('pln-status pay-status', tone)}>
        {tone === 'wait' && !timedOut && (
          <span aria-hidden='true' className='pay-status-bar' />
        )}
        <div className='pln-status-top'>
          <span className='pln-active-ic'>
            {tone === 'wait' ? (
              <span className='pay-spin' />
            ) : (
              <Icon name={tone === 'ok' ? 'lucide:check' : 'lucide:info'} />
            )}
          </span>
          <div className='pln-status-body'>
            <h3>{title}</h3>
            <p>{text}</p>
          </div>
          <div className='pln-status-next'>
            <span>{paid ? t`Paid` : t`Due today`}</span>
            <h3>{amountText}</h3>
            <p>{planName}</p>
          </div>
        </div>

        {(waiting || tone === 'bad' || timedOut) && (
          <div className='pln-status-foot'>
            <p className='pay-secure-inline'>
              <Icon name='lucide:lock' />
              {t`Processed by Stripe. EZOFIS never sees your card details.`}
            </p>
            <span className='pay-status-acts'>
              {waiting && reopen && (
                <Button
                  icon='lucide:external-link'
                  label={t`Open payment page again`}
                  size='md'
                  variant='outline'
                  onClick={() => globalThis.open(reopen, '_blank', 'noopener')}
                />
              )}
              {(waiting || expired || timedOut) && (
                <Button
                  label={waiting ? t`Cancel` : t`Back to billing details`}
                  size='md'
                  variant='outline'
                  onClick={onCancelled}
                />
              )}
            </span>
          </div>
        )}
      </section>

      {/* What the page turns into once the plan is active: the paid Plan page's cards, still loading. */}
      <div aria-hidden='true' className={cn('pln-usage pay-preview', tone)}>
        {[
          { icon: 'lucide:star', label: t`Plan`, value: planName },
          {
            icon: 'lucide:users',
            label: t`Users`,
            value: users ? t`${users} seats` : '',
          },
          {
            icon: 'lucide:sparkles',
            label: t`AI credits`,
            value: credits ? t`${credits} / month` : '',
          },
          { icon: 'lucide:calendar', label: t`Renews on`, value: '' },
        ].map((m) => (
          <div className='pln-meter' key={m.label}>
            <span className='pln-meter-label'>
              <Icon name={m.icon} />
              {m.label}
            </span>
            <div className='pln-meter-value'>
              {m.value || <span className='pay-sk w60' />}
            </div>
            <span className='pay-sk w40' />
          </div>
        ))}
      </div>
    </div>
  )
}
