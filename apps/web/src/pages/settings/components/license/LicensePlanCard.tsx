import { useLingui } from '@lingui/react/macro'
import type {
  CurrentLicense,
  SubscriptionDetails,
  SubscriptionInvoice,
} from '@/features/license/api'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import { featureLabel } from '@/features/license/api'
import cn from '@/utils/cn'

type Tone = 'bad' | 'muted' | 'ok' | 'warn'

const DAY_MS = 86_400_000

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

const BAR: Record<Tone, string> = {
  bad: 'from-red-9 to-red-10',
  muted: 'from-gray-8 to-gray-9',
  ok: 'from-primary-9 to-secondary-9',
  warn: 'from-orange-9 to-red-9',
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

const Tile = ({
  children,
  hint,
  icon,
  label,
}: {
  children: React.ReactNode
  hint?: React.ReactNode
  icon: string
  label: string
}) => (
  <div className='flex min-w-0 items-start gap-3 rounded-xl border border-gray-3 bg-gray-1 px-3.5 py-3'>
    <span className='flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary-3 text-primary-11'>
      <Icon name={icon} />
    </span>
    <div className='min-w-0'>
      <div className='text-12 text-gray-10'>{label}</div>
      <div className='mt-0.5 truncate text-14 font-semibold text-gray-13'>
        {children}
      </div>
      {hint ? (
        <div className='mt-0.5 truncate text-12 text-gray-10'>{hint}</div>
      ) : null}
    </div>
  </div>
)

type Props = {
  /** The online subscription (Stripe), when the plan was bought online. */
  details?: null | SubscriptionDetails
  /** Bought online: the license key was applied automatically (small chip next to Manage billing). */
  keyApplied?: boolean
  license: CurrentLicense
  managing: boolean
  /** The workspace (tenant) name shown in the Workspace tile. */
  tenantName?: string
  /** Opens the billing portal (card, invoices, cancel). */
  onManage: () => void
  /** A cancelled subscription can be bought again from the Upgrade page. */
  onUpgrade: () => void
}

/**
 * License page, paid plans: one card for the plan and its subscription. Plan, status and the current period up top;
 * next payment, payment method and workspace; what is included; recent invoices.
 * The subscription status follows the payment service's webhooks: Active, Payment failed, Cancels on …, Cancelled.
 */
const LicensePlanCard = ({
  details: d,
  keyApplied = false,
  license,
  managing,
  tenantName,
  onManage,
  onUpgrade,
}: Props) => {
  const { t } = useLingui()

  const ended = d?.status === 'canceled'
  const failed = Boolean(
    d && ['incomplete', 'past_due', 'unpaid'].includes(d.status),
  )
  const cancelling = Boolean(d && !ended && d.cancelAt)

  let badge: { label: string; tone: Tone } = { label: t`Active`, tone: 'ok' }
  if (ended) badge = { label: t`Cancelled`, tone: 'bad' }
  else if (failed) badge = { label: t`Payment failed`, tone: 'warn' }
  else if (cancelling)
    badge = { label: t`Cancels on ${day(d?.cancelAt)}`, tone: 'muted' }
  else if (!d && license.status === 'GRACE')
    badge = { label: t`Grace period`, tone: 'warn' }
  else if (!d && license.status !== 'ACTIVE')
    badge = { label: license.status, tone: 'muted' }

  // Current period: the license term (matches the key and certificate).
  let start: Date | null = null
  if (license.termStart) start = new Date(`${license.termStart}T00:00:00Z`)
  else if (d?.startedAt) start = new Date(d.startedAt)
  let end: Date | null = null
  if (license.termEnd) end = new Date(`${license.termEnd}T23:59:59Z`)
  else if (d?.currentPeriodEnd) end = new Date(d.currentPeriodEnd)
  const total =
    start && end
      ? Math.max(1, Math.round((end.getTime() - start.getTime()) / DAY_MS))
      : 0
  const left = end
    ? Math.max(0, Math.ceil((end.getTime() - Date.now()) / DAY_MS))
    : 0
  const used = total
    ? Math.min(100, Math.round(((total - Math.min(left, total)) / total) * 100))
    : 0

  let endLabel = t`Valid until`
  if (d && !ended && !cancelling) endLabel = t`Renews`
  else if (cancelling || ended) endLabel = t`Ends`

  const card = d?.cardLast4
    ? `${(d.cardBrand ?? t`Card`).toUpperCase()} •••• ${d.cardLast4}`
    : '—'
  const cardExp =
    d?.cardExpMonth && d.cardExpYear
      ? t`Expires ${String(d.cardExpMonth).padStart(2, '0')}/${String(d.cardExpYear).slice(-2)}`
      : undefined

  let next: React.ReactNode = '—'
  let nextHint: React.ReactNode
  if (ended) next = t`Ended ${day(d?.canceledAt ?? d?.currentPeriodEnd)}`
  else if (cancelling) {
    next = t`No more payments`
    nextHint = t`Plan ends ${day(d?.cancelAt)}`
  } else if (d?.nextAmount != null && d.currentPeriodEnd) {
    next = money(d.nextAmount, d.currency)
    nextHint = t`on ${day(d.currentPeriodEnd)}`
  }

  const monthly =
    d?.nextAmount != null && !ended && !cancelling
      ? ` · ${t`${money(d.nextAmount, d.currency)} / month`}`
      : ''

  const included = [
    t`Folders, forms and workflows`,
    t`AI document processing`,
    ...(license.canCreateSandbox ? [t`Sandbox for testing changes`] : []),
    ...license.features.map((f) => featureLabel(f)),
  ]

  let action: React.ReactNode = null
  if (d && ended)
    action = (
      <Button
        icon='lucide:arrow-up'
        label={t`Upgrade again`}
        size='md'
        onClick={onUpgrade}
      />
    )
  else if (d)
    action = (
      <Button
        className={failed ? undefined : 'bg-[var(--surface)]'}
        icon='lucide:credit-card'
        label={failed ? t`Fix payment` : t`Manage billing`}
        loading={managing}
        size='md'
        variant={failed ? 'solid' : 'outline'}
        onClick={onManage}
      />
    )

  return (
    <div className='overflow-hidden rounded-2xl border border-primary-6 bg-[var(--surface)] shadow-sm'>
      {/* Plan */}
      <div className='bg-gradient-to-br from-primary-3 via-primary-2 to-secondary-2 px-5 py-4'>
        <div className='flex flex-wrap items-start justify-between gap-3'>
          <div className='flex min-w-0 items-center gap-3.5'>
            <span className='flex size-11 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-primary-9 to-secondary-9 text-20 text-white shadow-sm'>
              <Icon name='lucide:crown' />
            </span>
            <div className='min-w-0'>
              <div className='text-11 font-semibold tracking-wide text-primary-11 uppercase'>
                {t`Your plan`}
              </div>
              <div className='flex flex-wrap items-center gap-2'>
                <span className='text-20 leading-tight font-semibold text-gray-13'>
                  {t`${license.planName} Plan`}
                </span>
                <Badge label={badge.label} tone={badge.tone} />
              </div>
              <div className='mt-0.5 text-13 text-gray-11'>
                {t`${license.maxUsers} named users`}
                {monthly}
              </div>
            </div>
          </div>
          <div className='flex flex-wrap items-center gap-2'>
            {keyApplied ? (
              // Bought online: the key was applied automatically, nothing to paste.
              <span
                className='inline-flex h-7 items-center gap-1 rounded-full border border-green-6 bg-green-2 px-2.5 text-11 font-medium text-green-11'
                title={t`Your license key was applied automatically when you paid. The certificate and receipt are in your email.`}
              >
                <Icon name='lucide:badge-check' />
                {t`License key applied`}
              </span>
            ) : null}
            {action}
          </div>
        </div>

        {start && end ? (
          <div className='mt-4'>
            <div className='flex items-baseline justify-between gap-3 text-12 text-gray-11'>
              <span>
                {t`Started`}{' '}
                <span className='font-medium text-gray-13'>
                  {day(start.toISOString())}
                </span>
              </span>
              <span>
                {endLabel}{' '}
                <span className='font-medium text-gray-13'>
                  {day(end.toISOString())}
                </span>
              </span>
            </div>
            <div className='mt-1.5 h-2 w-full overflow-hidden rounded-full bg-[var(--surface)]'>
              <div
                style={{ width: `${Math.max(used, 2)}%` }}
                className={cn(
                  'h-full rounded-full bg-gradient-to-r transition-all duration-700 ease-out',
                  BAR[badge.tone],
                )}
              />
            </div>
            <div className='mt-1 text-right text-11 text-gray-10'>
              {left === 1
                ? t`1 day left in this period`
                : t`${left} days left in this period`}
            </div>
          </div>
        ) : null}
      </div>

      {failed && (
        <p className='mx-5 mt-4 flex items-start gap-2 rounded-lg border border-orange-6 bg-orange-2 px-3 py-2 text-12 text-orange-11'>
          <Icon className='mt-0.5 shrink-0' name='lucide:alert-triangle' />
          {t`We couldn't charge your card. Update your payment method to keep your plan; EZOFIS keeps working in the meantime.`}
        </p>
      )}

      {/* Billing at a glance */}
      <div className='grid grid-cols-1 gap-3 px-5 pt-4 sm:grid-cols-3'>
        {d ? (
          <>
            <Tile
              hint={nextHint}
              icon='lucide:calendar-clock'
              label={t`Next payment`}
            >
              {next}
            </Tile>
            <Tile
              hint={cardExp}
              icon='lucide:credit-card'
              label={t`Payment method`}
            >
              {card}
            </Tile>
          </>
        ) : (
          <>
            <Tile icon='lucide:calendar-check' label={t`Valid until`}>
              {day(end?.toISOString())}
            </Tile>
            <Tile icon='lucide:key-round' label={t`Licensed by`}>
              {t`License key`}
            </Tile>
          </>
        )}
        {d ? (
          // Bought online: the billing name and email on the invoices (changed in Manage billing).
          <Tile
            icon='lucide:receipt-text'
            label={t`Billing information`}
            hint={
              <span title={d.billingEmail ?? undefined}>
                {d.billingEmail || '—'}
              </span>
            }
          >
            <span title={d.billingName ?? undefined}>
              {d.billingName || tenantName || '—'}
            </span>
          </Tile>
        ) : (
          <Tile icon='lucide:building-2' label={t`Workspace`}>
            <span title={tenantName}>{tenantName || '—'}</span>
          </Tile>
        )}
      </div>

      {/* What's included */}
      <div className='px-5 pt-4'>
        <div className='mb-2 text-12 font-medium text-gray-10'>
          {t`What's included`}
        </div>
        <ul className='flex flex-wrap gap-1.5'>
          {included.map((item) => (
            <li
              className='inline-flex items-center gap-1.5 rounded-full border border-green-5 bg-green-2 px-2.5 py-1 text-12 text-green-12'
              key={item}
            >
              <Icon className='text-green-11' name='lucide:check' />
              {item}
            </li>
          ))}
        </ul>
      </div>

      {d && d.invoices.length > 0 ? (
        <div className='mt-4 border-t border-gray-3 px-5 py-3'>
          <div className='mb-1 text-12 font-medium text-gray-10'>
            {t`Recent invoices`}
          </div>
          <ul className='flex flex-col divide-y divide-gray-3'>
            {d.invoices.map((inv) => (
              <InvoiceRow inv={inv} key={inv.id} />
            ))}
          </ul>
        </div>
      ) : (
        <div className='h-4' />
      )}

      {d && !d.live && (
        <p className='border-t border-gray-3 px-5 py-2 text-12 text-gray-10'>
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
      <span className='flex w-32 items-center gap-2 text-gray-12'>
        <Icon className='text-gray-9' name='lucide:receipt' />
        {day(inv.date)}
      </span>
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

LicensePlanCard.displayName = 'LicensePlanCard'
export default LicensePlanCard
