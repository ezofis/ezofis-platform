import { useLingui } from '@lingui/react/macro'
import Button from '@/components/base/button/Button'
import SettingsPageHeader from '@/pages/settings/components/SettingsPageHeader'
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

/** Settings → Sandbox: trial state and what moves to live (push, history and testers come with the push engine). */
const SandboxSettings = ({ onBack }: { onBack: () => void }) => {
  const { t } = useLingui()
  const status = useSandboxStore((s) => s.status)
  const setOpen = useSandboxStore((s) => s.setOpen)
  const switchTo = useSandboxStore((s) => s.switchTo)
  if (!status) return null
  const isTrial = status.environment === 'sandbox' && !status.pairedTenantId

  return (
    <div className='flex h-full min-h-0 flex-col'>
      <SettingsPageHeader
        title={t`Sandbox`}
        actions={
          isTrial ? (
            status.goLiveRequestedAtUtc ? null : (
              <Button
                label={t`Move to App`}
                size='md'
                variant='solid'
                onClick={() => setOpen({ wizardOpen: true })}
              />
            )
          ) : status.environment === 'live' && status.canSwitch ? (
            <Button
              label={t`Open Sandbox`}
              size='md'
              variant='solid'
              onClick={() => void switchTo('sandbox')}
            />
          ) : null
        }
        onBack={onBack}
      />
      <div className='grid gap-4 overflow-auto p-4 md:grid-cols-2'>
        <p className='text-13 text-gray-11 md:col-span-2'>
          {isTrial
            ? t`Your ${status.trialDays}-day trial runs in this sandbox.`
            : t`Test changes safely, then push them to App. Only setup moves; documents never move.`}
        </p>
        <div className='rounded-lg border border-gray-3 bg-[var(--surface)] px-4 py-2'>
          {isTrial ? (
            <>
              <Row
                label={t`Status`}
                value={
                  status.goLiveRequestedAtUtc
                    ? t`Moving to App`
                    : status.locked
                      ? t`Trial ended`
                      : t`Trial`
                }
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
              <Row label={t`App`} value={t`Not created yet`} />
            </>
          ) : (
            <>
              <Row
                label={t`Paired with`}
                value={`${status.tenantName} · ${status.environment === 'sandbox' ? t`App` : t`Sandbox`}`}
              />
              <Row
                label={t`You are in`}
                value={status.environment === 'sandbox' ? t`Sandbox` : t`App`}
              />
              <Row
                label={t`Billing`}
                value={
                  status.environment === 'sandbox' ? t`Not billed` : t`App plan`
                }
              />
            </>
          )}
        </div>
        <div className='rounded-lg border border-gray-3 bg-[var(--surface)] px-4 py-2'>
          <Row label={t`What moves to App`} value='' />
          <Row
            label={t`✓ Folders, forms, workflows, lookups, roles, templates`}
            value=''
          />
          <Row label={t`✕ Documents, requests, test users`} value='' />
        </div>
      </div>
    </div>
  )
}

export default SandboxSettings
