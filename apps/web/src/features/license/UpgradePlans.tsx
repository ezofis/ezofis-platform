import type { AxiosError } from 'axios'
import { useLingui } from '@lingui/react/macro'
import { useMutation } from '@tanstack/react-query'
import { useState } from 'react'
import { getV6ApiErrorMessage } from '@/api/v6/auth'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import showToast from '@/components/base/toast/showToast'
import cn from '@/utils/cn'
import {
  type UpgradeIssued,
  upgradeLicense,
  type UpgradePlan,
  type UpgradeResult,
  useCurrentLicense,
} from './api'
import ApplyLicenseKeyDialog from './ApplyLicenseKeyDialog'
import './license.css'

/** Same limits as the plan catalogue (license_authority.la_plan_catalogue); the API checks them again. */
export const PLAN_USERS: Record<UpgradePlan, { max?: number; min: number }> = {
  Business: { min: 25 },
  Enterprise: { min: 100 },
  Starter: { max: 10, min: 1 },
}

type Props = {
  /** Cancel, or Continue after the plan is active. */
  onClose: () => void
  /** Called after the key is activated (e.g. to refresh the trial chip / lock). */
  onUpgraded?: (result: UpgradeResult) => void
}

/**
 * Upgrade plans (the /upgrade page): pick Starter / Business / Enterprise and the number of users. "Get license key"
 * issues the plan's key for this workspace and shows its activation code once, to copy. The admin activates it here
 * ("Activate now") or later in Settings → License & Subscription → Apply license key, with a review step first.
 * The workspace keeps all its data. Payment happens outside the app.
 * Entry points: trial chip, trial-ended screen, user menu, Settings → Sandbox and License & Subscription.
 */
const UpgradePlans = ({ onClose, onUpgraded }: Props) => {
  const { t } = useLingui()
  const current = useCurrentLicense(true)
  const [plan, setPlan] = useState<UpgradePlan>('Business')
  const [users, setUsers] = useState(25)
  const [issued, setIssued] = useState<null | UpgradeIssued>(null)
  const [applyOpen, setApplyOpen] = useState(false)
  const [done, setDone] = useState<null | UpgradeResult>(null)
  const inUse = current.data?.usersInUse ?? 1
  const limits = PLAN_USERS[plan]
  const validation =
    users < limits.min
      ? t`${plan} starts at ${limits.min} users.`
      : limits.max && users > limits.max
        ? t`Starter allows up to 10 users. Choose Business for more.`
        : null

  const upgrade = useMutation({
    mutationFn: () => upgradeLicense(plan, users),
    onSuccess: setIssued,
  })
  const serverError = upgrade.error
    ? getV6ApiErrorMessage(
        (upgrade.error as AxiosError).response?.data,
        t`The upgrade could not be completed. Try again.`,
      )
    : null

  const close = () => {
    upgrade.reset()
    setIssued(null)
    setDone(null)
    onClose()
  }

  const cards: {
    credits: string
    desc: string
    features: string[]
    icon: string
    id: UpgradePlan
    popular?: boolean
    users: string
  }[] = [
    {
      credits: t`1,500 AI credits / month`,
      desc: t`For small teams`,
      features: [
        t`Folders, forms and workflows`,
        t`AI document processing`,
        t`Credits shared by all users`,
      ],
      icon: 'lucide:sparkles',
      id: 'Starter',
      users: t`Up to 10 users`,
    },
    {
      credits: t`60,000+ AI credits / year`,
      desc: t`For growing teams`,
      features: [
        t`Everything in Starter`,
        t`Multi-agent workflows`,
        t`API access and ERP connectors`,
        t`Sandbox for testing changes`,
      ],
      icon: 'lucide:briefcase-business',
      id: 'Business',
      popular: true,
      users: t`From 25 users`,
    },
    {
      credits: t`300,000+ AI credits / year`,
      desc: t`For large or regulated teams`,
      features: [
        t`Everything in Business`,
        t`SSO / SAML`,
        t`Advanced audit and retention`,
        t`Cloud, hybrid or on-premise`,
      ],
      icon: 'lucide:building-2',
      id: 'Enterprise',
      users: t`From 100 users`,
    },
  ]

  if (issued && !done) {
    const copy = () => {
      void navigator.clipboard?.writeText(issued.activationCode)
      showToast({ message: t`License key copied`, variant: 'success' })
    }
    return (
      <div className='lic-upgrade mx-auto max-w-[560px] space-y-4 rounded-xl border border-gray-3 bg-[var(--surface)] p-6'>
        <div className='text-center'>
          <span className='mx-auto flex size-12 items-center justify-center rounded-full bg-primary-3 text-primary-11'>
            <Icon className='size-6' name='lucide:key-round' />
          </span>
          <h2 className='mt-3 text-17 font-semibold text-gray-13'>{t`Your license key is ready`}</h2>
          <p className='mt-1 text-13 text-gray-11'>
            {t`${issued.users} users. Copy the key and keep it safe: it is shown only once.`}
          </p>
        </div>
        <div className='flex items-center justify-between gap-3 rounded-lg border border-gray-4 bg-gray-2 px-4 py-3'>
          <span
            className='font-mono text-17 font-semibold tracking-wider text-gray-13 select-all'
            data-testid='activation-code'
          >
            {issued.activationCode}
          </span>
          <Button
            icon='lucide:copy'
            label={t`Copy`}
            size='sm'
            variant='outline'
            onClick={copy}
          />
        </div>
        <p className='text-12 text-gray-10'>
          {t`Activate it now, or later in Settings → License & Subscription → Apply license key. You will see what is included before anything changes.`}
        </p>
        <div className='flex justify-end gap-2'>
          <Button label={t`Later`} variant='outline' onClick={close} />
          <Button
            icon='lucide:badge-check'
            label={t`Activate now`}
            onClick={() => setApplyOpen(true)}
          />
        </div>
        <ApplyLicenseKeyDialog
          initialCode={issued.activationCode}
          opened={applyOpen}
          onApplied={(r) => {
            setDone(r)
            onUpgraded?.(r)
          }}
          onClose={() => setApplyOpen(false)}
        />
      </div>
    )
  }

  if (done) {
    return (
      <div className='lic-upgrade lic-upgrade-done mx-auto max-w-[480px] space-y-4 rounded-xl border border-gray-3 bg-[var(--surface)] p-6 text-center'>
        <span className='mx-auto flex size-12 items-center justify-center rounded-full bg-green-3 text-green-11'>
          <Icon className='size-6' name='lucide:party-popper' />
        </span>
        <div>
          <h2 className='text-17 font-semibold text-gray-13'>{t`${done.license.planName} plan is active`}</h2>
          <p className='mt-1 text-13 text-gray-11'>
            {t`${done.license.maxUsers} users. Your workspace, data and settings are kept. Everything is unlocked.`}
          </p>
        </div>
        {done.license.canCreateSandbox && (
          <p className='text-12 text-gray-10'>{t`You can now create a sandbox to test changes safely.`}</p>
        )}
        <Button className='mx-auto' label={t`Continue`} onClick={close} />
      </div>
    )
  }

  return (
    <div className='lic-upgrade mx-auto max-w-[960px] space-y-4'>
      <div className='pc-head'>
        <div>
          <h2>{t`Upgrade your workspace`}</h2>
          <p>{t`Pick what fits your team today. Your workspace and data stay exactly as they are.`}</p>
        </div>
        <span className='pc-free'>
          <Icon name='lucide:shield-check' />
          {t`No payment needed now`}
        </span>
      </div>

      <div aria-label={t`Plan`} className='pc-grid' role='radiogroup'>
        {cards.map((c) => (
          <label
            className={cn('pc-card', plan === c.id && 'on', c.popular && 'pop')}
            key={c.id}
          >
            <input
              checked={plan === c.id}
              name='licPlan'
              type='radio'
              onChange={() => {
                setPlan(c.id)
                const r = PLAN_USERS[c.id]
                setUsers((n) =>
                  Math.min(r.max ?? Infinity, Math.max(n, r.min, inUse)),
                )
                upgrade.reset()
              }}
            />
            {c.popular && <span className='pc-badge'>{t`Most popular`}</span>}
            <div className='pc-top'>
              <span className='pc-ic'>
                <Icon name={c.icon} />
              </span>
              <span className='pc-title'>
                <b className='pc-name'>{c.id}</b>
                <span className='pc-desc'>{c.desc}</span>
              </span>
              <span aria-hidden='true' className='pc-radio'>
                {plan === c.id && <Icon name='lucide:check' />}
              </span>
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
                  <Icon name='lucide:check' />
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
          <span>{t`${inUse} people use this workspace today. You can add more later.`}</span>
        </div>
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
            onChange={(e) => setUsers(Math.max(1, Number(e.target.value) || 1))}
          />
          <button
            aria-label={t`More users`}
            type='button'
            onClick={() => setUsers((n) => n + 1)}
          >
            <Icon name='lucide:plus' />
          </button>
        </div>
      </div>

      {(validation ?? serverError) && (
        <div className='lic-error'>{validation ?? serverError}</div>
      )}

      <div className='flex items-center justify-between gap-3'>
        <p className='pc-note'>{t`You get a license key to activate. The plan runs one year from activation. Billing details will follow from EZOFIS.`}</p>
        <span className='flex shrink-0 gap-2'>
          <Button
            disabled={upgrade.isPending}
            label={t`Cancel`}
            variant='outline'
            onClick={close}
          />
          <Button
            disabled={Boolean(validation)}
            label={t`Get ${plan} license key`}
            loading={upgrade.isPending}
            onClick={() => {
              if (!validation) upgrade.mutate()
            }}
          />
        </span>
      </div>
    </div>
  )
}

UpgradePlans.displayName = 'UpgradePlans'
export default UpgradePlans
