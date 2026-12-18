import { useLingui } from '@lingui/react/macro'
import Button from '@/components/base/button/Button'
import SettingsPageHeader from '@/pages/settings/components/SettingsPageHeader'
import { appTenantName, sandboxTenantName } from './tenantNames'
import useSandboxStore from './useSandboxStore'
import './sandbox.css'

const fmt = (iso?: null | string) =>
  iso
    ? new Date(iso).toLocaleDateString(undefined, {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      })
    : '—'

const Row = ({ label, value }: { label: string; value: React.ReactNode }) => (
  <div className='flex items-center justify-between gap-4 border-b border-gray-3 py-2 text-13 last:border-0'>
    <span className='text-gray-10'>{label}</span>
    <b className='text-right font-medium text-gray-13'>{value}</b>
  </div>
)

/**
 * Settings → Sandbox. Trial App: trial state and Upgrade. Paid App (Starter, Business or Enterprise): Create sandbox (once).
 * App with a sandbox, or inside the sandbox: the pair and Open Sandbox / Back to App.
 */
const SandboxSettings = ({ onBack }: { onBack: () => void }) => {
  const { t } = useLingui()
  const status = useSandboxStore((s) => s.status)
  const openUpgrade = useSandboxStore((s) => s.openUpgrade)
  const askCreateSandbox = useSandboxStore((s) => s.askCreateSandbox)
  const switchTo = useSandboxStore((s) => s.switchTo)
  if (!status) return null
  const isSandbox = status.environment === 'sandbox'
  const paired = !!status.pairedTenantId

  let action = null
  if (status.canCreateSandbox)
    action = (
      <Button
        label={t`Create sandbox`}
        size='md'
        variant='solid'
        onClick={askCreateSandbox}
      />
    )
  else if (!isSandbox && status.canSwitch)
    action = (
      <Button
        label={t`Open Sandbox`}
        size='md'
        variant='solid'
        onClick={() => void switchTo('sandbox')}
      />
    )
  else if (status.isTrial || (!paired && !isSandbox))
    action = (
      <Button
        label={t`Upgrade`}
        size='md'
        variant='solid'
        onClick={openUpgrade}
      />
    )

  let intro = t`Test changes safely in the sandbox, then push them to App. Only setup moves; documents never move.`
  if (status.canCreateSandbox)
    intro = t`Create a sandbox to practise safely before you go live. It starts as a copy of your App's setup (workflows, forms and folders) with the same users. Documents are not copied.`
  else if (status.isTrial && status.locked)
    intro = t`Your trial has ended. Upgrade to keep using your App and Sandbox.`

  return (
    <div className='flex h-full min-h-0 flex-col'>
      <SettingsPageHeader actions={action} title={t`Sandbox`} onBack={onBack} />
      <div className='grid gap-4 overflow-auto p-4 md:grid-cols-2'>
        <p className='text-13 text-gray-11 md:col-span-2'>{intro}</p>
        <div className='rounded-lg border border-gray-3 bg-[var(--surface)] px-4 py-2'>
          {status.isTrial ? (
            <>
              <Row
                label={t`Status`}
                value={status.locked ? t`Trial ended (view only)` : t`Trial`}
              />
              <Row
                label={t`Ends`}
                value={`${fmt(status.trialEndsAtUtc)} (${t`${status.trialDaysLeft ?? 0} days left`})`}
              />
              <Row
                label={t`Extra days`}
                value={
                  status.extensionUsed
                    ? t`Used`
                    : t`${status.extensionDays} days, once`
                }
              />
              <Row
                label={t`Sandbox`}
                value={
                  paired
                    ? isSandbox
                      ? t`You are in the sandbox`
                      : t`Created`
                    : t`Not created yet`
                }
              />
            </>
          ) : paired ? (
            <>
              <Row
                label={t`Paired with`}
                value={
                  isSandbox
                    ? `${appTenantName(status.tenantName)} · ${t`App`}`
                    : sandboxTenantName(status.tenantName)
                }
              />
              <Row
                label={t`You are in`}
                value={isSandbox ? t`Sandbox` : t`App`}
              />
              <Row
                label={t`Billing`}
                value={isSandbox ? t`Not billed` : t`App plan`}
              />
            </>
          ) : (
            <>
              <Row label={t`Plan`} value={status.plan ?? '—'} />
              <Row label={t`Sandbox`} value={t`Not created yet`} />
            </>
          )}
        </div>
        <div className='rounded-lg border border-gray-3 bg-[var(--surface)] px-4 py-2'>
          <Row label={t`What the sandbox has`} value='' />
          <Row
            label={t`✓ Folders, forms, workflows, lookups, roles and users`}
            value=''
          />
          <Row label={t`✕ Documents and requests`} value='' />
        </div>
      </div>
    </div>
  )
}

export default SandboxSettings
