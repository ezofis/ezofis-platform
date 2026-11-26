import { useLingui } from '@lingui/react/macro'
import type {
  SubscriptionDetails,
  SubscriptionInvoice,
} from '@/features/license/api'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import cn from '@/utils/cn'

type Tone = 'bad' | 'muted' | 'ok' | 'warn'

const money = (cents: number, currency: string) =>
  new Intl.NumberFormat(undefined, { currency, style: 'currency' }).format(
    cents / 100,
  )

const day = (iso?: null | string) =>
  iso
    ? new Date(iso).toLocaleDateString(undefined, {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      })
    : '—'

const BADGE: Record<Tone, string> = {
  bad: 'border-red-6 bg-red-2 text-red-11',
  muted: 'border-gray-5 bg-gray-2 text-gray-11',
  ok: 'border-green-6 bg-green-2 text-green-11',
  warn: 'border-orange-6 bg-orange-2 text-orange-11',
}

const Badge = ({ label, tone }: { label: string; tone: Tone }) => (
  <span
    className={cn(
      'inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-11 font-medium',
      BADGE[tone],
    )}
  >
    <span className='size-1.5 rounded-full bg-current' />
    {label}
  </span>
)

const Field = ({
  children,
  label,
}: {
  children: React.ReactNode
  label: string
}) => (
  <div className='min-w-0'>
    <div className='text-12 text-gray-10'>{label}</div>
    <div className='mt-0.5 truncate text-13 font-medium text-gray-13'>
      {children}
    </div>
  </div>
)

type Props = {
  details: SubscriptionDetails
  managing: boolean
  /** Opens the billing portal (card, invoices, cancel). */
  onManage: () => void
  /** A cancelled subscription can be bought again from the Upgrade page. */
  onUpgrade: () => void
}

/**
 * License page: the online subscription at a glance (status, start, next payment, card) and the recent invoices.
 * The status follows the payment service's webhooks: Active, Payment failed, Cancels on …, Cancelled.
 */
const LicenseSubscriptionCard = ({
  details: d,
  managing,
  onManage,
  onUpgrade,
}: Props) => {
  const { t } = useLingui()
  const ended = d.status === 'canceled'
  const failed = ['incomplete', 'past_due', 'unpaid'].includes(d.status)
  const cancelling = !ended && Boolean(d.cancelAt)

  let badge: { label: string; tone: Tone } = { label: t`Active`, tone: 'ok' }
  if (ended) badge = { label: t`Cancelled`, tone: 'bad' }
  else if (failed) badge = { label: t`Payment failed`, tone: 'warn' }
  else if (cancelling)
    badge = { label: t`Cancels on ${day(d.cancelAt)}`, tone: 'muted' }

  const card = d.cardLast4
    ? `${(d.cardBrand ?? t`Card`).toUpperCase()} •••• ${d.cardLast4}`
    : '—'
  const cardExp =
    d.cardExpMonth && d.cardExpYear
      ? t`expires ${String(d.cardExpMonth).padStart(2, '0')}/${String(d.cardExpYear).slice(-2)}`
      : null

  let next: React.ReactNode = '—'
  if (ended) next = t`Ended ${day(d.canceledAt ?? d.currentPeriodEnd)}`
  else if (cancelling) next = t`No more payments`
  else if (d.nextAmount != null && d.currentPeriodEnd)
    next = t`${money(d.nextAmount, d.currency)} on ${day(d.currentPeriodEnd)}`

  return (
    <div className='rounded-xl border border-gray-3 bg-[var(--surface)]'>
      <div className='flex flex-wrap items-start justify-between gap-3 px-4 pt-3'>
        <div className='min-w-0'>
          <div className='text-12 font-medium text-gray-10'>{t`Subscription`}</div>
          <div className='mt-0.5 flex flex-wrap items-center gap-2'>
            <span className='text-15 font-semibold text-gray-13'>
              {t`${d.plan} · ${d.users} users`}
            </span>
            <Badge label={badge.label} tone={badge.tone} />
          </div>
        </div>
        {ended ? (
          <Button
            icon='lucide:arrow-up'
            label={t`Upgrade again`}
            size='md'
            onClick={onUpgrade}
          />
        ) : (
          <Button
            icon='lucide:credit-card'
            label={failed ? t`Fix payment` : t`Manage billing`}
            loading={managing}
            size='md'
            variant={failed ? 'solid' : 'outline'}
            onClick={onManage}
          />
        )}
      </div>

      {failed && (
        <p className='mx-4 mt-3 flex items-start gap-2 rounded-lg border border-orange-6 bg-orange-2 px-3 py-2 text-12 text-orange-11'>
          <Icon className='mt-0.5 shrink-0' name='lucide:alert-triangle' />
          {t`We couldn't charge your card. Update your payment method to keep your plan; EZOFIS keeps working in the meantime.`}
        </p>
      )}

      <div className='mt-3 grid grid-cols-1 gap-3 border-t border-gray-3 px-4 py-3 sm:grid-cols-3'>
        <Field label={t`Started`}>{day(d.startedAt)}</Field>
        <Field label={cancelling ? t`Plan ends` : t`Next payment`}>
          {cancelling ? day(d.cancelAt) : next}
        </Field>
        <Field label={t`Payment method`}>
          {card}
          {cardExp && (
            <span className='ml-1.5 text-12 font-normal text-gray-10'>
              {cardExp}
            </span>
          )}
        </Field>
      </div>

      {d.invoices.length > 0 && (
        <div className='border-t border-gray-3 px-4 py-3'>
          <div className='mb-2 text-12 font-medium text-gray-10'>{t`Recent invoices`}</div>
          <ul className='flex flex-col divide-y divide-gray-3'>
            {d.invoices.map((inv) => (
              <InvoiceRow inv={inv} key={inv.id} />
            ))}
          </ul>
        </div>
      )}

      {!d.live && (
        <p className='border-t border-gray-3 px-4 py-2 text-12 text-gray-10'>
          {t`Payment details could not be loaded right now. Try again in a minute.`}
        </p>
      )}
    </div>
  )
}

const InvoiceRow = ({ inv }: { inv: SubscriptionInvoice }) => {
  const { t } = useLingui()
  const status: Record<string, { label: string; tone: Tone }> = {
    open: { label: t`Due`, tone: 'warn' },
    paid: { label: t`Paid`, tone: 'ok' },
    uncollectible: { label: t`Unpaid`, tone: 'bad' },
    void: { label: t`Void`, tone: 'muted' },
  }
  const s = status[inv.status] ?? { label: inv.status, tone: 'muted' as Tone }
  return (
    <li className='flex flex-wrap items-center gap-x-4 gap-y-1 py-2 text-13'>
      <span className='w-28 text-gray-12'>{day(inv.date)}</span>
      <span className='min-w-0 flex-1 truncate text-gray-10'>
        {inv.number ?? '—'}
      </span>
      <span className='w-24 text-right font-medium text-gray-13'>
        {money(inv.amount, inv.currency)}
      </span>
      <span className='w-20'>
        <Badge label={s.label} tone={s.tone} />
      </span>
      <span className='flex w-16 justify-end gap-2'>
        {inv.url && (
          <a
            className='text-gray-10 hover:text-gray-13'
            href={inv.url}
            rel='noreferrer'
            target='_blank'
            title={t`View invoice`}
          >
            <Icon name='lucide:external-link' />
          </a>
        )}
        {inv.pdfUrl && (
          <a
            className='text-gray-10 hover:text-gray-13'
            href={inv.pdfUrl}
            rel='noreferrer'
            target='_blank'
            title={t`Download PDF`}
          >
            <Icon name='lucide:download' />
          </a>
        )}
      </span>
    </li>
  )
}

LicenseSubscriptionCard.displayName = 'LicenseSubscriptionCard'
export default LicenseSubscriptionCard
