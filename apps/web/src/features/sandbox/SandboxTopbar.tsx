import { useLingui } from '@lingui/react/macro'
import { Menu as MantineMenu } from '@mantine/core'
import Menu from '@/components/base/menu/Menu'
import showToast from '@/components/base/toast/showToast'
import cn from '@/utils/cn'
import useSandboxStore from './useSandboxStore'
import './sandbox.css'

/** True while the current tenant is a sandbox (always the sandbox of a paid App). */
export const useIsSandbox = () =>
  useSandboxStore((s) => s.status?.environment === 'sandbox')

/** Left of the top bar: SANDBOX label, only inside a real sandbox. */
export const SandboxMark = () => {
  const { t } = useLingui()
  const isSandbox = useIsSandbox()
  if (!isSandbox) return null
  return <span className='sbx-pill'>{t`SANDBOX`}</span>
}

/** Right of the top bar: trial chip with Upgrade (trial App), and the App ⇄ Sandbox switcher. */
export const SandboxRight = () => {
  const { t } = useLingui()
  const status = useSandboxStore((s) => s.status)
  const viewOnly = useSandboxStore((s) => s.viewOnly)
  const setOpen = useSandboxStore((s) => s.setOpen)
  const openUpgrade = useSandboxStore((s) => s.openUpgrade)
  const switchTo = useSandboxStore((s) => s.switchTo)
  const askCreateSandbox = useSandboxStore((s) => s.askCreateSandbox)
  const bgCreating = useSandboxStore((s) => s.bgCreating)
  if (!status) return null

  const isSandbox = status.environment === 'sandbox'
  const showSwitcher = isSandbox || status.canSwitch || status.canCreateSandbox
  if (!status.isTrial && !showSwitcher) return null

  const days = status.trialDaysLeft ?? 0
  const total = Math.max(1, status.trialDays)
  const used = Math.min(
    100,
    Math.round(((total - Math.min(days, total)) / total) * 100),
  )
  const urgent = days <= 2

  const doSwitch = async (target: 'live' | 'sandbox') => {
    const error = await switchTo(target)
    if (error) showToast({ message: error, variant: 'error' })
  }
  const doCreate = askCreateSandbox

  let chip = null
  if (status.isTrial && viewOnly) {
    chip = (
      <span className='sbx-chip ro'>
        🔒 <b>{t`View only`}</b> · {t`trial ended`}
        <button type='button' onClick={openUpgrade}>{t`Upgrade`}</button>
        <button
          className='bk'
          type='button'
          onClick={() => setOpen({ viewOnly: false })}
        >
          {t`Close`}
        </button>
      </span>
    )
  } else if (status.isTrial) {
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
        <button type='button' onClick={openUpgrade}>{t`Upgrade`}</button>
      </span>
    )
  } else if (isSandbox) {
    chip = <span className='sbx-note'>{t`Changes here do not affect App`}</span>
  }

  if (bgCreating)
    chip = (
      <button
        className='sbx-chip sbx-bg'
        title={t`Show progress`}
        type='button'
        onClick={() => setOpen({ bgCreating: false, progressOpen: true })}
      >
        <span className='sbx-spin' />
        <b>{t`Creating sandbox…`}</b>
        <span className='sbx-bg-link'>{t`View`}</span>
      </button>
    )

  const envLabel = isSandbox ? t`Sandbox` : t`App`
  return (
    <div className='mr-2 flex items-center gap-3 max-md:hidden'>
      {chip}
      {showSwitcher && (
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
          {status.canCreateSandbox ? (
            <MantineMenu.Item className='!h-auto !p-0' onClick={doCreate}>
              <div className='sbx-env-opt'>
                <span className='sbx-dot off' />
                <div>
                  <b>{t`Create sandbox`}</b>
                  <span>{t`A copy of your App's setup to test changes safely. No documents.`}</span>
                </div>
              </div>
            </MantineMenu.Item>
          ) : (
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
          )}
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
        </Menu>
      )}
    </div>
  )
}
