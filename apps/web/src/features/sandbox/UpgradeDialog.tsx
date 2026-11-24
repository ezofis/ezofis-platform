import { useLingui } from '@lingui/react/macro'
import Button from '@/components/base/button/Button'
import useSandboxStore from './useSandboxStore'
import './sandbox.css'

/**
 * Placeholder for the license module's Upgrade dialog (plan choice, automatic license key, sets the tenant paid).
 * Everything opens it through useSandboxStore.openUpgrade(), so swapping this component is the only wiring needed.
 */
const UpgradeDialog = () => {
  const { t } = useLingui()
  const setOpen = useSandboxStore((s) => s.setOpen)
  const status = useSandboxStore((s) => s.status)
  const close = () => setOpen({ upgradeOpen: false })

  return (
    <div aria-modal='true' className='sbx-full' role='dialog'>
      <div className='sbx-fcard'>
        <div
          className='sbx-ic'
          style={{ background: 'var(--primary-3)', color: 'var(--primary-9)' }}
        >
          ↑
        </div>
        <h3>{t`Upgrade EZOFIS`}</h3>
        <p>{t`Keep everything you set up: users, folders, forms, workflows and documents stay as they are. Business and Enterprise include a sandbox for testing changes.`}</p>
        <div className='sbx-callout info'>
          {status?.isTrial
            ? t`${status.trialDaysLeft ?? 0} days left in your trial.`
            : t`Choose the plan that fits your team.`}
        </div>
        <div className='sbx-acts'>
          <Button
            className='full2 justify-center'
            label={t`Talk to sales`}
            size='lg'
            variant='solid'
            onClick={() =>
              globalThis.open('mailto:sales@ezofis.com', '_blank', 'noopener')
            }
          />
          <Button
            className='full2 justify-center'
            color='gray'
            label={t`Close`}
            size='lg'
            variant='outline'
            onClick={close}
          />
        </div>
      </div>
    </div>
  )
}

export default UpgradeDialog
