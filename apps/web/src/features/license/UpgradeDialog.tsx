import type { AxiosError } from 'axios'
import { useLingui } from '@lingui/react/macro'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { getV6ApiErrorMessage } from '@/api/v6/auth'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import Modal from '@/components/base/Modal'
import cn from '@/utils/cn'
import {
  licenseQueryKey,
  upgradeLicense,
  type UpgradePlan,
  type UpgradeResult,
  useCurrentLicense,
} from './api'
import './license.css'

/** Same limits as the plan catalogue (license_authority.la_plan_catalogue); the API checks them again. */
export const PLAN_USERS: Record<UpgradePlan, { max?: number; min: number }> = {
  Business: { min: 25 },
  Enterprise: { min: 100 },
  Starter: { max: 10, min: 1 },
}

type Props = {
  opened: boolean
  onClose: () => void
  /** Called after the plan is active (e.g. to refresh the trial chip / lock). */
  onUpgraded?: (result: UpgradeResult) => void
}

/**
 * Upgrade from the trial: pick Starter / Business / Enterprise and the number of users. On confirm the API
 * issues the plan's license key and applies it at once; the workspace keeps all its data. No payment yet.
 * Entry points: trial chip, trial-ended screen, Settings → License & Subscription.
 */
const UpgradeDialog = ({ opened, onClose, onUpgraded }: Props) => {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const current = useCurrentLicense(opened)
  const [plan, setPlan] = useState<UpgradePlan>('Business')
  const [users, setUsers] = useState(25)
  const [done, setDone] = useState<UpgradeResult | null>(null)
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
    onSuccess: (r) => {
      setDone(r)
      queryClient.setQueryData(licenseQueryKey, r.license)
      void queryClient.invalidateQueries({ queryKey: ['license'] })
      onUpgraded?.(r)
    },
  })
  const serverError = upgrade.error
    ? getV6ApiErrorMessage(
        (upgrade.error as AxiosError).response?.data,
        t`The upgrade could not be completed. Try again.`,
      )
    : null

  const close = () => {
    upgrade.reset()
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

  if (done) {
    return (
      <Modal opened={opened} width={480} onClose={close}>
        <div className='lic-upgrade space-y-4 p-6 text-center'>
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
      </Modal>
    )
  }

  return (
    <Modal
      closeOnInteractOutside={!upgrade.isPending}
      opened={opened}
      width={880}
      onClose={close}
    >
      <div className='lic-upgrade space-y-4 p-5'>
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
              key={c.id}
              className={cn(
                'pc-card',
                plan === c.id && 'on',
                c.popular && 'pop',
              )}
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
        </div>

        {(validation ?? serverError) && (
          <div className='lic-error'>{validation ?? serverError}</div>
        )}

        <div className='flex items-center justify-between gap-3'>
          <p className='pc-note'>{t`Your plan starts today for one year. Billing details will follow from EZOFIS.`}</p>
          <span className='flex shrink-0 gap-2'>
            <Button
              disabled={upgrade.isPending}
              label={t`Cancel`}
              variant='outline'
              onClick={close}
            />
            <Button
              disabled={Boolean(validation)}
              label={t`Upgrade to ${plan}`}
              loading={upgrade.isPending}
              onClick={() => {
                if (!validation) upgrade.mutate()
              }}
            />
          </span>
        </div>
      </div>
    </Modal>
  )
}

UpgradeDialog.displayName = 'UpgradeDialog'
export default UpgradeDialog
