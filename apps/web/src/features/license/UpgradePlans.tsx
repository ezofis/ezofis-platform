import { useLingui } from '@lingui/react/macro'
import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import cn from '@/utils/cn'
import {
  type UpgradePlan,
  upgradeRequestQueryKey,
  type UpgradeResult,
  useCurrentLicense,
  useUpgradeRequest,
} from './api'
import ApplyLicenseKeyDialog from './ApplyLicenseKeyDialog'
import RequestPlanDialog from './RequestPlanDialog'
import './license.css'

/** Starter is a flat 10 named users (the API fixes it to 10). */
const STARTER_USERS = 10

/** Same limits as the plan catalogue (license_authority.la_plan_catalogue); the API checks them again. */
export const PLAN_USERS: Record<UpgradePlan, { max?: number; min: number }> = {
  Business: { min: 25 },
  Enterprise: { min: 100 },
  Starter: { max: STARTER_USERS, min: STARTER_USERS },
}

const PLAN_NAMES: Record<string, UpgradePlan> = {
  BUSINESS: 'Business',
  ENTERPRISE: 'Enterprise',
  STARTER: 'Starter',
}

const fmtDate = (d?: null | string) =>
  d
    ? new Date(d).toLocaleDateString(undefined, {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      })
    : ''

type Props = {
  /** Back / Cancel / Done. */
  onClose: () => void
  /** Called after a key EZOFIS sent is applied here (e.g. to refresh the trial chip / lock). */
  onUpgraded?: (result: UpgradeResult) => void
}

/**
 * Upgrade plans (the /upgrade page). Following the License Module spec, EZOFIS issues every key: the admin picks
 * Starter (selected first; a flat 10 users) / Business / Enterprise and the number of users, then gives the contact
 * for EZOFIS sales (organisation, phone, email) and sends a request. It waits in License Center, Approvals; staff
 * approve and sign it and email the activation code, which the admin applies here or in Settings, License &
 * Subscription. A newer request replaces one still waiting. Payment happens outside the app (Stripe for Starter
 * comes in phase 2).
 */
const UpgradePlans = ({ onClose, onUpgraded }: Props) => {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const current = useCurrentLicense(true)
  const request = useUpgradeRequest(true)
  const [plan, setPlan] = useState<UpgradePlan>('Starter')
  const [users, setUsers] = useState(STARTER_USERS)
  const [picked, setPicked] = useState(false)
  const [sent, setSent] = useState(false)
  const [applyOpen, setApplyOpen] = useState(false)
  const [requestOpen, setRequestOpen] = useState(false)
  const inUse = current.data?.usersInUse ?? 1
  const starterTooSmall = inUse > STARTER_USERS
  const limits = PLAN_USERS[plan]

  const choose = (id: UpgradePlan) => {
    const r = PLAN_USERS[id]
    setPlan(id)
    setUsers((n) => Math.min(r.max ?? Infinity, Math.max(n, r.min, inUse)))
  }

  // Starter is selected first, unless more people already use the workspace than Starter includes.
  useEffect(() => {
    if (!picked && starterTooSmall && plan === 'Starter') choose('Business')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [picked, starterTooSmall, plan])

  const validation =
    plan === 'Starter' && starterTooSmall
      ? t`${inUse} people use this workspace. Starter includes ${STARTER_USERS} users; choose Business for more.`
      : users < limits.min
        ? t`${plan} starts at ${limits.min} users.`
        : null

  const close = () => {
    setSent(false)
    onClose()
  }

  const cards: {
    /** Ribbon on top of the card. */
    badge?: string
    credits: string
    desc: string
    features: string[]
    icon: string
    id: UpgradePlan
    price: string
    priceNote: string
    users: string
  }[] = [
    {
      badge: t`Best for small teams`,
      credits: t`1,500 AI credits / month`,
      desc: t`For small teams getting started`,
      features: [
        t`Folders, forms and workflows`,
        t`AI document processing`,
        t`Credits shared by all users`,
        t`Sandbox for testing changes`,
      ],
      icon: 'lucide:sparkles',
      id: 'Starter',
      price: t`$210 / month`,
      priceNote: t`10 users × $21 · $1,750 one-time setup, non-refundable`,
      users: t`10 users included`,
    },
    {
      badge: t`Most popular`,
      credits: t`60,000+ AI credits / year`,
      desc: t`For growing teams that automate more`,
      features: [
        t`Everything in Starter`,
        t`Multi-agent workflows`,
        t`API access and ERP connectors`,
      ],
      icon: 'lucide:briefcase-business',
      id: 'Business',
      price: t`Custom quote`,
      priceNote: t`EZOFIS sales prepares your offer`,
      users: t`From 25 users`,
    },
    {
      credits: t`300,000+ AI credits / year`,
      desc: t`For large or regulated organisations`,
      features: [
        t`Everything in Business`,
        t`SSO / SAML`,
        t`Advanced audit and retention`,
        t`Cloud, hybrid or on-premise`,
      ],
      icon: 'lucide:building-2',
      id: 'Enterprise',
      price: t`Custom quote`,
      priceNote: t`EZOFIS sales prepares your offer`,
      users: t`From 100 users`,
    },
  ]
  const selected = cards.find((c) => c.id === plan)!

  const hero = (title: string, text: string) => (
    <header className='lic-head'>
      <button
        aria-label={t`Back`}
        className='lic-back'
        type='button'
        onClick={close}
      >
        <Icon name='lucide:arrow-left' />
      </button>
      <div className='lic-head-text'>
        <h1>{title}</h1>
        <p>{text}</p>
      </div>
      <span className='lic-free'>
        <Icon name='lucide:shield-check' />
        {t`No payment needed now`}
      </span>
    </header>
  )

  const req = request.data
  const reqPlan = req ? (PLAN_NAMES[req.plan] ?? req.plan) : ''
  const applyDialog = (
    <ApplyLicenseKeyDialog
      opened={applyOpen}
      onApplied={(r) => {
        void queryClient.invalidateQueries({ queryKey: upgradeRequestQueryKey })
        onUpgraded?.(r)
      }}
      onClose={() => setApplyOpen(false)}
    />
  )

  if (sent && req) {
    return (
      <div className='lic-upgrade lic-page'>
        <div className='lic-scroll'>
          {hero(
            t`Request sent`,
            t`EZOFIS will review your request and email the activation code to you.`,
          )}
          <main className='lic-body'>
            <div className='lic-keycard'>
              <div className='lic-keycard-head'>
                <span className='lic-keycard-ic'>
                  <Icon name='lucide:send' />
                </span>
                <div>
                  <b>{t`${reqPlan} plan · ${req.users} users`}</b>
                  <span>{t`Request ${req.keyId} · sent ${fmtDate(req.requestedAt)}`}</span>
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
                  {t`You apply the code in Settings → License & Subscription`}
                </li>
              </ol>
              <p className='lic-keycard-note'>
                {t`Your trial keeps running until then. Your workspace, users and data stay as they are.`}
              </p>
              <div className='lic-keycard-acts'>
                <Button label={t`Done`} size='md' onClick={close} />
              </div>
            </div>
          </main>
        </div>
      </div>
    )
  }

  const banner = req ? (
    <div className={cn('lic-request', req.status)}>
      <Icon
        name={
          req.status === 'approved'
            ? 'lucide:mail-check'
            : req.status === 'rejected'
              ? 'lucide:circle-x'
              : 'lucide:clock-3'
        }
      />
      <div className='min-w-0 flex-1'>
        <b>
          {req.status === 'approved'
            ? t`Approved: ${reqPlan} plan · ${req.users} users`
            : req.status === 'rejected'
              ? t`Your request for ${reqPlan} was not approved`
              : t`Request sent: ${reqPlan} plan · ${req.users} users`}
        </b>
        <span>
          {req.status === 'approved'
            ? t`EZOFIS has emailed your activation code. Apply it to activate the plan.`
            : req.status === 'rejected'
              ? t`Contact EZOFIS sales, or send a new request below.`
              : t`Sent ${fmtDate(req.requestedAt)}. EZOFIS will email your activation code. A new request replaces this one.`}
        </span>
      </div>
      {req.status === 'approved' && (
        <Button
          label={t`Apply license key`}
          size='md'
          onClick={() => setApplyOpen(true)}
        />
      )}
    </div>
  ) : null

  return (
    <div className='lic-upgrade lic-page'>
      <div className='lic-scroll'>
        {hero(
          t`Upgrade your workspace`,
          t`Pick the plan that fits your team today. Your workspace, users and data stay exactly as they are.`,
        )}

        <main className='lic-body'>
          {banner}
          <div aria-label={t`Plan`} className='pc-grid' role='radiogroup'>
            {cards.map((c) => (
              <label
                key={c.id}
                className={cn(
                  'pc-card',
                  plan === c.id && 'on',
                  c.badge && 'pop',
                )}
              >
                <input
                  checked={plan === c.id}
                  name='licPlan'
                  type='radio'
                  onChange={() => {
                    setPicked(true)
                    choose(c.id)
                  }}
                />
                {c.badge && <span className='pc-badge'>{c.badge}</span>}
                <div className='pc-top'>
                  <span className='pc-ic'>
                    <Icon name={c.icon} />
                  </span>
                  <span aria-hidden='true' className='pc-radio'>
                    {plan === c.id && <Icon name='lucide:check' />}
                  </span>
                </div>
                <div className='pc-title'>
                  <b className='pc-name'>{c.id}</b>
                  <span className='pc-desc'>{c.desc}</span>
                </div>
                <div className='pc-price'>
                  <b>{c.price}</b>
                  <span>{c.priceNote}</span>
                </div>
                <div className='pc-stats'>
                  <span>
                    <Icon name='lucide:users' />
                    {c.users}
                  </span>
                  <span>
                    <Icon name='lucide:zap' />
                    {c.credits}
                  </span>
                </div>
                <ul className='pc-feat'>
                  {c.features.map((f) => (
                    <li key={f}>
                      <Icon name='lucide:circle-check' />
                      {f}
                    </li>
                  ))}
                </ul>
              </label>
            ))}
          </div>

          <div className='pc-users'>
            <div>
              <b>{t`Number of users`}</b>
              <span>
                {plan === 'Starter'
                  ? t`Starter includes ${STARTER_USERS} users. ${inUse} people use this workspace today.`
                  : t`${inUse} people use this workspace today. You can add more later.`}
              </span>
            </div>
            {plan === 'Starter' ? (
              <span className='pc-fixed'>{t`${STARTER_USERS} users`}</span>
            ) : (
              <div className='pc-step'>
                <button
                  aria-label={t`Fewer users`}
                  disabled={users <= 1}
                  type='button'
                  onClick={() => setUsers((n) => Math.max(1, n - 1))}
                >
                  <Icon name='lucide:minus' />
                </button>
                <input
                  aria-label={t`Number of users`}
                  min={1}
                  type='number'
                  value={users}
                  onChange={(e) =>
                    setUsers(Math.max(1, Number(e.target.value) || 1))
                  }
                />
                <button
                  aria-label={t`More users`}
                  type='button'
                  onClick={() => setUsers((n) => n + 1)}
                >
                  <Icon name='lucide:plus' />
                </button>
              </div>
            )}
          </div>

          {validation && <div className='lic-error'>{validation}</div>}
        </main>
      </div>

      <footer className='lic-bar'>
        <div className='lic-bar-in'>
          <div className='lic-bar-sum'>
            <span className='pc-ic on'>
              <Icon name={selected.icon} />
            </span>
            <div>
              <b>{t`${plan} · ${users} users`}</b>
              <span>
                {plan === 'Starter'
                  ? t`$210 / month + $1,750 one-time setup. EZOFIS reviews your request and emails your activation code.`
                  : t`EZOFIS sales contacts you, then emails your activation code.`}
              </span>
            </div>
          </div>
          <span className='flex shrink-0 gap-2'>
            <Button
              label={t`Cancel`}
              size='md'
              variant='outline'
              onClick={close}
            />
            <Button
              disabled={Boolean(validation)}
              size='md'
              suffixIcon='lucide:arrow-right'
              label={
                req?.status === 'pending'
                  ? t`Send new request`
                  : t`Request ${plan} plan`
              }
              onClick={() => {
                if (!validation) setRequestOpen(true)
              }}
            />
          </span>
        </div>
      </footer>
      <RequestPlanDialog
        opened={requestOpen}
        plan={plan}
        users={users}
        onClose={() => setRequestOpen(false)}
        onSent={(r) => {
          queryClient.setQueryData(upgradeRequestQueryKey, r)
          setRequestOpen(false)
          setSent(true)
        }}
      />
      {applyDialog}
    </div>
  )
}

UpgradePlans.displayName = 'UpgradePlans'
export default UpgradePlans
