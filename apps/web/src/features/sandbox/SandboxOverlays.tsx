import { useLingui } from '@lingui/react/macro'
import { useEffect, useState } from 'react'
import Button from '@/components/base/button/Button'
import showToast from '@/components/base/toast/showToast'
import UpgradeDialog from '@/features/license/UpgradeDialog'
import SuccessCelebration from '@/pages/dashboard/workflows/accounts-payable/components/setup/components/steps/step-four/components/SuccessCelebration'
import authUserStore from '@/stores/authUserStore'
import cn from '@/utils/cn'
import type { TenantJob } from './api'
import { extendTrial, getSandboxJob } from './api'
import PushToAppDialog from './PushToAppDialog'
import useSandboxStore, { getRememberedEnv } from './useSandboxStore'
import './sandbox.css'

const fmt = (iso?: null | string) =>
  iso
    ? new Date(iso).toLocaleDateString(undefined, {
        day: 'numeric',
        month: 'short',
      })
    : '—'
const fmtLong = (iso?: null | string) =>
  iso
    ? new Date(iso).toLocaleDateString(undefined, {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      })
    : '—'
const daysUntil = (iso?: null | string) =>
  iso
    ? Math.max(
        0,
        Math.ceil((new Date(iso).getTime() - Date.now()) / 86_400_000),
      )
    : 0

/** "Your 7-day trial has ended": upgrade, request 7 more days (once), see what you built (view only). */
const TrialEndedScreen = () => {
  const { t } = useLingui()
  const status = useSandboxStore((s) => s.status)!
  const setOpen = useSandboxStore((s) => s.setOpen)
  const openUpgrade = useSandboxStore((s) => s.openUpgrade)
  const setStatus = useSandboxStore((s) => s.setStatus)
  const [busy, setBusy] = useState(false)
  const deleteOn = status.deleteAfterUtc
  const left = daysUntil(deleteOn)

  const extend = async () => {
    setBusy(true)
    const { data, error } = await extendTrial()
    setBusy(false)
    if (!data) {
      showToast({ message: error, variant: 'error' })
      return
    }
    setStatus(data)
    showToast({
      message: t`Your trial has ${data.extensionDays} more days`,
      variant: 'success',
    })
  }

  return (
    <div aria-modal='true' className='sbx-full' role='dialog'>
      <div className='sbx-fcard'>
        <div
          className='sbx-ic'
          style={{ background: 'var(--sb-soft)', color: 'var(--sb)' }}
        >
          ⏱
        </div>
        <h3>{t`Your ${status.trialDays}-day trial has ended`}</h3>
        <p>{t`EZOFIS is now view only. Nothing is deleted: your folders, forms, workflows and documents are safe.`}</p>
        {deleteOn && (
          <div className='sbx-del'>
            <span>
              {t`Your account will be deleted on`} <b>{fmtLong(deleteOn)}</b>
            </span>
            <b>{t`in ${left} days`}</b>
          </div>
        )}
        <div className='sbx-tl'>
          <div className='done'>
            <i>✓</i>
            <b>{fmt(status.trialEndsAtUtc)}</b>
            {t`Trial ended`}
            <br />
            {t`view only`}
          </div>
          <div className='now'>
            <i />
            <b>{t`Today`}</b>
            {t`Upgrade or ask for more days`}
          </div>
          <div className='end'>
            <i />
            <b>{fmt(deleteOn)}</b>
            {t`Account`}
            <br />
            {t`deleted`}
          </div>
        </div>
        <div className='sbx-callout'>
          {t`Upgrade to keep working. Everything stays as it is: your setup, users and documents.`}
        </div>
        <div className='sbx-acts'>
          <Button
            className='full2 justify-center'
            label={t`Upgrade now`}
            size='lg'
            variant='solid'
            onClick={openUpgrade}
          />
          <Button
            className='justify-center'
            color='gray'
            disabled={status.extensionUsed}
            loading={busy}
            size='lg'
            variant='outline'
            label={
              status.extensionUsed
                ? t`${status.extensionDays} more days (used)`
                : t`Request ${status.extensionDays} more days`
            }
            onClick={extend}
          />
          <Button
            className='justify-center'
            color='gray'
            label={t`See what you built`}
            size='lg'
            variant='outline'
            onClick={() => setOpen({ viewOnly: true })}
          />
          <Button
            className='full2 justify-center'
            color='gray'
            label={t`Talk to sales`}
            size='lg'
            variant='ghost'
            onClick={() =>
              globalThis.open('mailto:sales@ezofis.com', '_blank', 'noopener')
            }
          />
        </div>
        <small className='text-center text-12 text-gray-10'>
          {t`"Request ${status.extensionDays} more days" can be used once. "See what you built" is view only: nothing can be changed and workflows do not run.`}
        </small>
      </div>
    </div>
  )
}

/** "Where do you want to go?" for users who can use both Live and Sandbox. */
const EnvChooser = () => {
  const { t } = useLingui()
  const status = useSandboxStore((s) => s.status)!
  const switchTo = useSandboxStore((s) => s.switchTo)
  const switching = useSandboxStore((s) => s.switching)
  const email = authUserStore((s) => s.session?.email ?? '')
  const [remember, setRemember] = useState(false)
  const last = getRememberedEnv() ?? status.environment

  const pick = async (target: 'live' | 'sandbox') => {
    const error = await switchTo(target, remember)
    if (error) showToast({ message: error, variant: 'error' })
  }

  return (
    <div aria-modal='true' className='sbx-choose' role='dialog'>
      <div className='sbx-choose-in'>
        <h2>{t`Where do you want to go?`}</h2>
        <p>{t`Your account (${email}) can use both. You can switch any time from the top bar.`}</p>
        <div className='sbx-cards'>
          <button
            autoFocus={last === 'live'}
            className='sbx-card lv'
            disabled={switching}
            type='button'
            onClick={() => pick('live')}
          >
            <span className='top'>
              <i />
              <b>{t`App`}</b>
              {last === 'live' && <span className='last'>{t`Last used`}</span>}
            </span>
            <span>{t`Your real work: real users, real documents and requests.`}</span>
          </button>
          <button
            autoFocus={last === 'sandbox'}
            className='sbx-card sb'
            disabled={switching}
            type='button'
            onClick={() => pick('sandbox')}
          >
            <span className='top'>
              <i />
              <b>{t`Sandbox`}</b>
              {last === 'sandbox' && (
                <span className='last'>{t`Last used`}</span>
              )}
            </span>
            <span>{t`Build and test folders, forms and workflows. Nothing here changes App.`}</span>
          </button>
        </div>
        <label className='flex items-center justify-center gap-2 text-13 text-gray-11'>
          <input
            checked={remember}
            type='checkbox'
            onChange={(e) => setRemember(e.target.checked)}
          />
          {t`Remember my choice on this device (skip this screen next time)`}
        </label>
      </div>
    </div>
  )
}

/** Create sandbox progress (reads catalog.TenantJobs), then "Open Sandbox". */
const CreateProgressScreen = () => {
  const { t } = useLingui()
  const setOpen = useSandboxStore((s) => s.setOpen)
  const load = useSandboxStore((s) => s.load)
  const switchTo = useSandboxStore((s) => s.switchTo)
  const closeChooser = useSandboxStore((s) => s.closeChooser)
  const [job, setJob] = useState<null | TenantJob>(null)

  useEffect(() => {
    let alive = true
    const tick = async () => {
      const { data } = await getSandboxJob()
      if (!alive) return
      if (data) setJob(data)
      if (data?.status === 'done') return
      if (data?.status === 'failed') {
        await load()
        return
      }
      setTimeout(() => void tick(), 1500)
    }
    void tick()
    return () => {
      alive = false
    }
  }, [load])

  const steps = [
    { at: 10, label: t`Create your sandbox database and tables` },
    { at: 50, label: t`Add your users` },
    { at: 65, label: t`Copy your workflows, forms and folders (no documents)` },
    { at: 90, label: t`Link App and Sandbox` },
  ]
  const target = job?.status === 'done' ? 100 : (job?.progress ?? 0)
  const failed = job?.status === 'failed'
  // Shown progress climbs smoothly to the server's progress, so every step visibly completes.
  const [shown, setShown] = useState(0)
  useEffect(() => {
    if (failed || shown >= target) return
    const id = setTimeout(() => setShown((v) => Math.min(target, v + 5)), 120)
    return () => clearTimeout(id)
  }, [shown, target, failed])
  const done = job?.status === 'done' && shown >= 100

  const openSandbox = async () => {
    const error = await switchTo('sandbox')
    if (error) showToast({ message: error, variant: 'error' })
  }

  return (
    <div aria-modal='true' className='sbx-full' role='dialog'>
      <div className='sbx-fcard'>
        <div
          className='sbx-ic'
          style={
            done
              ? { background: 'var(--sb-soft)', color: 'var(--sb)' }
              : { background: 'var(--primary-3)', color: 'var(--primary-9)' }
          }
        >
          {done ? '✓' : '⧉'}
        </div>
        <h3>
          {done
            ? t`Your sandbox is ready`
            : failed
              ? t`Creating the sandbox failed`
              : t`Creating your sandbox`}
        </h3>
        <p>
          {done
            ? t`Your App's workflows, forms and folders are ready in the sandbox. Test changes there, then push them to App.`
            : failed
              ? job?.error ||
                t`Something went wrong. Nothing was changed in your App. Try again.`
              : job?.status === 'queued' || !job
                ? t`Waiting to start…`
                : t`This takes a minute. You can keep this screen open.`}
        </p>
        <div className='h-2 overflow-hidden rounded-full bg-[var(--gray-3)]'>
          <div
            style={{ width: `${shown}%` }}
            className={cn(
              'h-full transition-[width] duration-300',
              done ? 'bg-[var(--lv)]' : 'bg-[var(--primary-9)]',
            )}
          />
        </div>
        <div className='grid gap-1.5 text-13'>
          {steps.map((s, k) => {
            const next = steps[k + 1]?.at ?? 100
            const state =
              shown >= next ? 'd' : shown >= s.at && !failed ? 'r' : ''
            return (
              <div className='flex items-center gap-2' key={s.label}>
                <span
                  className={cn(
                    'grid size-5 place-items-center rounded-full border text-11',
                    state === 'd'
                      ? 'border-[var(--lv)] bg-[var(--lv)] text-white'
                      : state === 'r'
                        ? 'border-[var(--primary-9)]'
                        : 'border-[var(--gray-5)]',
                  )}
                >
                  {state === 'd' ? '✓' : ''}
                </span>
                <span className={state ? 'text-gray-13' : 'text-gray-10'}>
                  {s.label}
                </span>
              </div>
            )
          })}
        </div>
        <div className='sbx-callout info'>
          {t`Only setup is copied. Your App's documents and requests stay in App.`}
        </div>
        {done && (
          <SuccessCelebration
            buttonIcon='lucide:arrow-up-right'
            buttonLabel={t`Open Sandbox`}
            description={t`A copy of your App's setup is ready in the sandbox.\nTest changes there and push them to App when ready.`}
            loadingLabel={t`Opening your sandbox...`}
            title={t`Your sandbox is ready!`}
            onClose={() => {
              setOpen({ progressOpen: false })
              closeChooser()
              void load()
            }}
            onCreateRequest={openSandbox}
          />
        )}
        {failed && (
          <Button
            className='justify-center'
            color='gray'
            label={t`Close`}
            size='lg'
            variant='outline'
            onClick={() => setOpen({ progressOpen: false })}
          />
        )}
      </div>
    </div>
  )
}

/** Mounted once in the app shell: loads the sandbox status and shows the sandbox screens. */
const SandboxOverlays = () => {
  const load = useSandboxStore((s) => s.load)
  const status = useSandboxStore((s) => s.status)
  const viewOnly = useSandboxStore((s) => s.viewOnly)
  const upgradeOpen = useSandboxStore((s) => s.upgradeOpen)
  const setOpen = useSandboxStore((s) => s.setOpen)
  const progressOpen = useSandboxStore((s) => s.progressOpen)
  const chooserOpen = useSandboxStore((s) => s.chooserOpen)
  const isAuthenticated = authUserStore((s) => s.isAuthenticated)

  useEffect(() => {
    if (isAuthenticated) void load()
  }, [isAuthenticated, load])

  // Keep the days-left chip honest on long sessions.
  useEffect(() => {
    if (!isAuthenticated) return
    const id = setInterval(() => void load(), 30 * 60_000)
    return () => clearInterval(id)
  }, [isAuthenticated, load])

  if (!status) return null
  return (
    <>
      {status.locked && !viewOnly && !upgradeOpen && <TrialEndedScreen />}
      {chooserOpen && <EnvChooser />}
      {progressOpen && <CreateProgressScreen />}
      <UpgradeDialog
        opened={upgradeOpen}
        onClose={() => setOpen({ upgradeOpen: false })}
        onUpgraded={() => {
          // Paid now: the trial chip, lock and view-only mode go away; Create sandbox may appear.
          setOpen({ upgradeOpen: false, viewOnly: false })
          void load()
        }}
      />
      <PushToAppDialog />
    </>
  )
}

export default SandboxOverlays
