import { useLingui } from '@lingui/react/macro'
import { Menu as MantineMenu } from '@mantine/core'
import Menu from '@/components/base/menu/Menu'
import showToast from '@/components/base/toast/showToast'
import cn from '@/utils/cn'
import useSandboxStore from './useSandboxStore'
import './sandbox.css'

/** True while the current tenant is a sandbox (trial or paired). */
export const useIsSandbox = () =>
  useSandboxStore((s) => s.status?.environment === 'sandbox')

/** Left of the top bar: SANDBOX label. */
export const SandboxMark = () => {
  const { t } = useLingui()
  const isSandbox = useIsSandbox()
  const viewOnly = useSandboxStore((s) => s.viewOnly)
  if (!isSandbox) return null
  return viewOnly ? (
    <span className='sbx-pill ro'>{t`SANDBOX · VIEW ONLY`}</span>
  ) : (
    <span className='sbx-pill'>{t`SANDBOX`}</span>
  )
}

/** Right of the top bar: trial chip / note and the Live ⇄ Sandbox switcher. */
export const SandboxRight = () => {
  const { t } = useLingui()
  const status = useSandboxStore((s) => s.status)
  const viewOnly = useSandboxStore((s) => s.viewOnly)
  const setOpen = useSandboxStore((s) => s.setOpen)
  const switchTo = useSandboxStore((s) => s.switchTo)
  if (!status) return null

  const isSandbox = status.environment === 'sandbox'
  const isTrial = isSandbox && !status.pairedTenantId
  if (!isSandbox && !status.canSwitch) return null

  const days = status.trialDaysLeft ?? 0
  const total = Math.max(1, status.trialDays)
  const used = Math.min(
    100,
    Math.round(((total - Math.min(days, total)) / total) * 100),
  )
  const urgent = days <= 2
  const goLive = () => setOpen({ wizardOpen: true })

  const doSwitch = async (target: 'live' | 'sandbox') => {
    const error = await switchTo(target)
    if (error) showToast({ message: error, variant: 'error' })
  }

  let chip = null
  if (isTrial && status.goLiveRequestedAtUtc) {
    chip = (
      <span className='sbx-chip pend'>
        ⏳ <b>{t`Moving to App`}</b> · {t`setting up your App`}
      </span>
    )
  } else if (viewOnly) {
    chip = (
      <span className='sbx-chip ro'>
        🔒 <b>{t`View only`}</b> · {t`trial ended`}
        <button type='button' onClick={goLive}>{t`Move to App`}</button>
        <button
          className='bk'
          type='button'
          onClick={() => setOpen({ viewOnly: false })}
        >
          {t`Close`}
        </button>
      </span>
    )
  } else if (isTrial) {
    chip = (
      <span
        className={cn('sbx-chip', urgent && 'urgent')}
        title={t`Your free trial ends in ${days} days`}
      >
        ⏳ <b>{days === 1 ? t`1 day left` : t`${days} days left`}</b>{' '}
        {t`in trial`}
        <span className='tb'>
          <i style={{ width: `${used}%` }} />
        </span>
        <button type='button' onClick={goLive}>{t`Move to App`}</button>
      </span>
    )
  } else if (isSandbox) {
    chip = <span className='sbx-note'>{t`Changes here do not affect App`}</span>
  }

  const envLabel = isSandbox ? t`Sandbox` : t`App`
  return (
    <div className='mr-2 flex items-center gap-3 max-md:hidden'>
      {chip}
      <Menu
        position='bottom-end'
        width={300}
        target={
          <button className='sbx-env-btn' type='button'>
            <span className={cn('sbx-dot', isSandbox ? 'sb' : 'lv')} />
            {envLabel} ▾
          </button>
        }
      >
        {isTrial ? (
          <>
            <div className='sbx-env-hd'>{status.tenantName}</div>
            <MantineMenu.Item className='!h-auto !p-0'>
              <div className='sbx-env-opt'>
                <span className='sbx-dot sb' />
                <div>
                  <b>{t`Sandbox (trial)`}</b>
                  <span>{t`${days} days left. Build and test your setup.`}</span>
                </div>
                <span className='cur'>{t`Current`}</span>
              </div>
            </MantineMenu.Item>
            <MantineMenu.Item className='!h-auto !p-0' onClick={goLive}>
              <div className='sbx-env-opt'>
                <span className='sbx-dot off' />
                <div>
                  <b>{t`App`}</b>
                  <span>{t`Not created yet. Move to App when you are ready.`}</span>
                </div>
              </div>
            </MantineMenu.Item>
            <div className='sbx-env-sep' />
            <MantineMenu.Item className='!h-auto !p-0' onClick={goLive}>
              <div className='sbx-env-link'>
                {t`Move to App now`} <span>→</span>
              </div>
            </MantineMenu.Item>
          </>
        ) : (
          <>
            <div className='sbx-env-hd'>{t`${status.tenantName} · switch environment`}</div>
            <MantineMenu.Item
              className='!h-auto !p-0'
              onClick={() => doSwitch('live')}
            >
              <div className='sbx-env-opt'>
                <span className='sbx-dot lv' />
                <div>
                  <b>{t`App`}</b>
                  <span>{t`Real users and real documents.`}</span>
                </div>
                {!isSandbox && <span className='cur'>{t`Current`}</span>}
              </div>
            </MantineMenu.Item>
            <MantineMenu.Item
              className='!h-auto !p-0'
              onClick={() => doSwitch('sandbox')}
            >
              <div className='sbx-env-opt'>
                <span className='sbx-dot sb' />
                <div>
                  <b>{t`Sandbox`}</b>
                  <span>{t`Test new folders, forms and workflows safely.`}</span>
                </div>
                {isSandbox && <span className='cur'>{t`Current`}</span>}
              </div>
            </MantineMenu.Item>
            {isSandbox && (
              <>
                <div className='sbx-env-sep' />
                <MantineMenu.Item
                  className='!h-auto !p-0'
                  onClick={() => doSwitch('live')}
                >
                  <div className='sbx-env-link'>
                    {t`Back to App`} <span>→</span>
                  </div>
                </MantineMenu.Item>
              </>
            )}
          </>
        )}
      </Menu>
    </div>
  )
}
