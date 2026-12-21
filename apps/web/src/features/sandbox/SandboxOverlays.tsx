import { useLingui } from '@lingui/react/macro'
import { useNavigate, useRouterState } from '@tanstack/react-router'
import { useEffect, useRef, useState } from 'react'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import showToast from '@/components/base/toast/showToast'
import AppShellSkeleton from '@/components/common/AppShellSkeleton'
import useAskAIStore from '@/components/common/ask-ai/stores/useAskAIStore'
import talkToSales, {
  closeSalesChatOffPage,
} from '@/components/common/ask-ai/talkToSales'
import Logo from '@/components/common/Logo'
import SuccessCelebration from '@/pages/dashboard/workflows/accounts-payable/components/setup/components/steps/step-four/components/SuccessCelebration'
import useSetupStore from '@/pages/dashboard/workflows/accounts-payable/stores/useSetupStore'
import useDmsSetupStore from '@/pages/dashboard/workflows/document-repository/stores/useDmsSetupStore'
import authUserStore from '@/stores/authUserStore'
import usePlaygroundStore from '@/stores/usePlaygroundStore'
import cn from '@/utils/cn'
import type { TenantJob } from './api'
import { getSandboxJob, createSandbox as startCreateSandbox } from './api'
import AppSetupPrompt from './AppSetupPrompt'
import { useApSetupCheck } from './apSetupCheck'
import { isSetupPostponed, setupModeOf } from './firstSetup'
import PushAllDialog from './PushAllDialog'
import PushToAppDialog from './PushToAppDialog'
import { TRIAL_CARD_SHOWN_KEY } from './sandboxLocked'
import {
  AUTO_OPEN_SANDBOX_KEY,
  flag,
  launchSetup,
  START_IN_SANDBOX_KEY,
  takePendingSetup,
} from './startInSandbox'
import SwitchingBar from './SwitchingBar'
import useCanUpgrade from './useCanUpgrade'
import useSandboxStore, { getRememberedEnv } from './useSandboxStore'
import ViewOnlyHint from './ViewOnlyHint'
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

/** EZOFIS logo in the top-left corner of the full-screen sandbox screens. */
const Brand = () => (
  <div className='sbx-brand'>
    <Logo />
  </div>
)

/**
 * Inside a sandbox whose time is up: a sign-up sandbox (no App yet, 30 days) goes live with "Switch to App";
 * the sandbox of an App whose trial ended sends the user to the App (Upgrade lives there).
 */
const SandboxEndedScreen = () => {
  const { t } = useLingui()
  const status = useSandboxStore((s) => s.status)!
  const setOpen = useSandboxStore((s) => s.setOpen)
  const openUpgrade = useSandboxStore((s) => s.openUpgrade)
  const preLive = !!status.preLive

  return (
    <div aria-modal='true' className='sbx-full' role='dialog'>
      <Brand />
      <div className='sbx-fcard'>
        <div
          className='sbx-ic'
          style={{ background: 'var(--sb-soft)', color: 'var(--sb)' }}
        >
          ⏱
        </div>
        <h3>
          {preLive
            ? t`Your sandbox time has ended`
            : t`Your App's trial has ended`}
        </h3>
        <p>
          {preLive
            ? t`The sandbox is now view only. Nothing is deleted. Switch to App to create your live App and start its free trial.`
            : t`Your 7-day trial covers the App and the Sandbox. Both are view only until you activate a plan. Nothing is deleted.`}
        </p>
        <div className='sbx-acts'>
          {preLive ? (
            <Button
              className='full2 justify-center'
              icon='lucide:arrow-left-right'
              label={t`Switch to App`}
              size='lg'
              variant='solid'
              onClick={() => setOpen({ pushAllOpen: true, viewOnly: true })}
            />
          ) : (
            <Button
              className='full2 justify-center'
              label={t`Activate your plan`}
              size='lg'
              variant='solid'
              onClick={openUpgrade}
            />
          )}
          <Button
            className='full2 justify-center'
            color='gray'
            label={t`See what you built`}
            size='lg'
            variant='outline'
            onClick={() => setOpen({ viewOnly: true })}
          />
        </div>
      </div>
    </div>
  )
}

/** "Your 7-day trial has ended": upgrade, see what you built (view only) or talk to sales. */
const TrialEndedScreen = () => {
  const { t } = useLingui()
  const status = useSandboxStore((s) => s.status)!
  const setOpen = useSandboxStore((s) => s.setOpen)
  const openUpgrade = useSandboxStore((s) => s.openUpgrade)
  const deleteOn = status.deleteAfterUtc
  const left = daysUntil(deleteOn)

  return (
    <div aria-modal='true' className='sbx-full' role='dialog'>
      <Brand />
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
            <span>
              {t`Trial ended`}
              <br />
              {t`view only`}
            </span>
          </div>
          <div className='now'>
            <i />
            <b>{t`Today`}</b>
            <span>{t`Choose a plan`}</span>
          </div>
          <div className='end'>
            <i />
            <b>{fmt(deleteOn)}</b>
            <span>
              {t`Account`}
              <br />
              {t`deleted`}
            </span>
          </div>
        </div>
        <div className='sbx-callout'>
          {t`Upgrade to keep working. Everything stays as it is: your setup, users and documents.`}
        </div>
        <div className='sbx-acts'>
          <Button
            className='justify-center'
            label={t`Upgrade now`}
            size='lg'
            variant='solid'
            onClick={openUpgrade}
          />
          <Button
            className='justify-center'
            color='gray'
            label={t`Continue in view only`}
            size='lg'
            variant='outline'
            onClick={() => setOpen({ viewOnly: true })}
          />
          <small className='full2 -mt-1 text-center text-12 text-gray-10'>
            {t`You can look around, but you can't create or change anything until you upgrade.`}
          </small>
        </div>
        <div className='flex items-center justify-center gap-1 text-12 text-gray-10'>
          {t`Questions?`}
          <Button
            color='primary'
            label={t`Talk to sales`}
            size='sm'
            variant='ghost'
            onClick={() => {
              // Like Talk to sales on the Upgrade page: the AI Assistant, opened there (this screen does not cover it).
              openUpgrade()
              talkToSales(
                t`I'd like to talk to sales about a plan for my team.`,
                '/upgrade',
              )
            }}
          />
        </div>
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

/** "Create your sandbox?": says exactly what will happen; nothing starts until the admin clicks Proceed. */
const ConfirmCreateScreen = () => {
  const { t } = useLingui()
  const setOpen = useSandboxStore((s) => s.setOpen)
  const createSandbox = useSandboxStore((s) => s.createSandbox)
  const [busy, setBusy] = useState(false)

  const proceed = async () => {
    setBusy(true)
    const error = await createSandbox()
    setBusy(false)
    if (error) showToast({ message: error, variant: 'error' })
  }
  const cancel = () => setOpen({ confirmCreateOpen: false })

  const steps = [
    {
      icon: 'lucide:database',
      text: t`A separate sandbox database is set up for your workspace.`,
      title: t`Create a sandbox database`,
    },
    {
      icon: 'lucide:users',
      text: t`Your users get access with the same login. No new invites.`,
      title: t`Add your users`,
    },
    {
      icon: 'lucide:flask-conical',
      text: t`It opens on its own setup page, with demo PO data and sample invoices to practise with.`,
      title: t`Practise with sample data`,
    },
    {
      icon: 'lucide:link-2',
      text: t`Switch between App and Sandbox from your profile menu.`,
      title: t`Link App and Sandbox`,
    },
  ]

  return (
    <div aria-modal='true' className='sbx-full' role='dialog'>
      <Brand />
      <div className='sbx-fcard sbx-confirm'>
        <div className='sbx-confirm-ic'>
          <Icon name='lucide:flask-conical' />
        </div>
        <h3>{t`Create your sandbox?`}</h3>
        <p>{t`A separate practice workspace for trying workflows with sample data. Here is what will happen:`}</p>
        <ol className='sbx-confirm-steps'>
          {steps.map((s, i) => (
            <li key={s.title}>
              <span className='n'>{i + 1}</span>
              <span className='ic'>
                <Icon name={s.icon} />
              </span>
              <span>
                <b>{s.title}</b>
                <small>{s.text}</small>
              </span>
            </li>
          ))}
        </ol>
        <div className='sbx-confirm-keep'>
          <Icon name='lucide:shield-check' />
          <span>
            <b>{t`Your App is not changed.`}</b>{' '}
            {t`Nothing is copied between App and Sandbox.`}
          </span>
        </div>
        <div className='sbx-confirm-acts'>
          <Button
            className='justify-center'
            color='gray'
            disabled={busy}
            label={t`Cancel`}
            size='xl'
            variant='outline'
            onClick={cancel}
          />
          <Button
            className='justify-center'
            label={t`Proceed and create sandbox`}
            loading={busy}
            size='xl'
            suffixIcon='lucide:arrow-right'
            onClick={proceed}
          />
        </div>
        <small className='text-center text-12 text-gray-10'>
          {t`Takes about a minute. You can follow each step on the next screen.`}
        </small>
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
    { at: 90, label: t`Link App and Sandbox` },
  ]
  const target = job?.status === 'done' ? 100 : (job?.progress ?? 0)
  const failed = job?.status === 'failed'
  // Shown progress climbs smoothly to the server's progress, so every step visibly completes.
  const [shown, setShown] = useState(0)
  // Reopened from the top bar: start at the server's progress instead of replaying every step.
  const [seeded, setSeeded] = useState(false)
  useEffect(() => {
    if (seeded || !job) return
    setSeeded(true)
    if (job.status === 'running' && job.progress > 10) setShown(job.progress)
  }, [job, seeded])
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

  // Started from onboarding ("start in Sandbox") or Switch to Sandbox: open it as soon as it is ready.
  useEffect(() => {
    if (!done || flag.get(AUTO_OPEN_SANDBOX_KEY) !== '1') return
    flag.set(AUTO_OPEN_SANDBOX_KEY, null)
    void openSandbox()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [done])

  return (
    <div aria-modal='true' className='sbx-full' role='dialog'>
      <Brand />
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
            ? t`Your sandbox is ready, with demo PO data and sample invoices to practise with.`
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
          {t`Nothing is copied from your App. The sandbox has its own setup and sample data.`}
        </div>
        {done && (
          <SuccessCelebration
            buttonIcon='lucide:arrow-up-right'
            buttonLabel={t`Open Sandbox`}
            description={t`Set up your workflow there with demo data.\nNothing you do there affects your App.`}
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
        {!done && !failed && (
          <Button
            className='justify-center'
            color='gray'
            icon='lucide:minimize-2'
            label={t`Run in background`}
            size='md'
            variant='outline'
            onClick={() => setOpen({ bgCreating: true, progressOpen: false })}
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

/**
 * Create sandbox running in the background: polls the job, then says when the sandbox is ready (or failed).
 * Also picks up a job that is still running after a page reload.
 */
const BackgroundCreateWatcher = () => {
  const { t } = useLingui()
  const bgCreating = useSandboxStore((s) => s.bgCreating)
  const progressOpen = useSandboxStore((s) => s.progressOpen || s.preparingOpen)
  const canCreate = useSandboxStore(
    (s) => s.status?.environment === 'live' && s.status.canCreateSandbox,
  )
  const setOpen = useSandboxStore((s) => s.setOpen)
  const load = useSandboxStore((s) => s.load)

  // After a reload: a create job still running → keep following it in the background.
  useEffect(() => {
    if (!canCreate || progressOpen || bgCreating) return
    let alive = true
    void getSandboxJob().then(({ data }) => {
      if (alive && (data?.status === 'running' || data?.status === 'queued'))
        setOpen({ bgCreating: true })
    })
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canCreate])

  useEffect(() => {
    if (!bgCreating || progressOpen) return
    let alive = true
    const tick = async () => {
      const { data } = await getSandboxJob()
      if (!alive) return
      if (data?.status === 'done') {
        setOpen({ bgCreating: false })
        await load()
        showToast({
          message: t`Your sandbox is ready. Open it from your profile menu → Open Sandbox.`,
          variant: 'success',
        })
        return
      }
      if (data?.status === 'failed' || !data) {
        setOpen({ bgCreating: false })
        await load()
        if (data)
          showToast({
            message:
              data.error ||
              t`Creating the sandbox failed. Nothing was changed in your App.`,
            variant: 'error',
          })
        return
      }
      setTimeout(() => void tick(), 3000)
    }
    void tick()
    return () => {
      alive = false
    }
  }, [bgCreating, progressOpen, load, setOpen, t])

  return null
}

/**
 * New account that chose "start in Sandbox" during onboarding: the sandbox was started then, so this only waits for
 * it to finish (or starts it if needed) with a short loader, then switches straight into it, where the chosen setup
 * (Accounts Payable or DMS) begins. No copy steps: a new App has nothing to copy.
 */
const GettingReadyScreen = () => {
  const { t } = useLingui()
  const switchTo = useSandboxStore((s) => s.switchTo)
  const setOpen = useSandboxStore((s) => s.setOpen)
  const navigate = useNavigate()
  const [error, setError] = useState('')

  useEffect(() => {
    let alive = true
    let started = false
    const tick = async () => {
      const { data } = await getSandboxJob()
      if (!alive) return
      if (data?.status === 'done') {
        const e = await switchTo('sandbox')
        if (e && alive) setError(e)
        return
      }
      if (!data || data.status === 'failed') {
        if (started || data?.status === 'failed') {
          if (data?.status === 'failed' && !started) {
            // A failed earlier run: try once more (it reuses the same sandbox id).
            started = true
            const { error: e } = await startCreateSandbox()
            if (e && alive) {
              setError(e)
              return
            }
          } else {
            setError(
              data?.error ||
                t`We could not prepare your sandbox. You can continue in your App.`,
            )
            return
          }
        } else {
          started = true
          const { error: e } = await startCreateSandbox()
          if (e && alive) {
            setError(e)
            return
          }
        }
      }
      setTimeout(() => void tick(), 1500)
    }
    void tick()
    return () => {
      alive = false
    }
  }, [switchTo, t])

  const continueInApp = () => {
    setOpen({ preparingOpen: false })
    const pending = takePendingSetup()
    if (pending)
      launchSetup(pending, () => void navigate({ replace: true, to: '/' }))
  }

  return (
    <div aria-modal='true' className='sbx-full' role='dialog'>
      <Brand />
      <div className='sbx-fcard sbx-ready'>
        {error ? (
          <>
            <div className='sbx-ic'>!</div>
            <h3>{t`Your sandbox isn't ready`}</h3>
            <p>{error}</p>
            <Button
              className='justify-center'
              label={t`Continue in App`}
              size='lg'
              onClick={continueInApp}
            />
          </>
        ) : (
          <>
            <span className='sbx-ready-spin' />
            <h3>{t`Getting your sandbox ready…`}</h3>
            <p>{t`Your sandbox opens in a moment. Nothing you do there affects your live App.`}</p>
          </>
        )}
      </div>
    </div>
  )
}

/** Sign-in: covers the App while the status decides whether this sign-in opens the sandbox instead. */
const SignInRoutingScreen = () => {
  const setOpen = useSandboxStore((s) => s.setOpen)
  // Never stuck: a slow status or switch shows the App after a few seconds.
  useEffect(() => {
    const id = setTimeout(
      () => setOpen({ lockedCover: false, routingSignIn: false }),
      8000,
    )
    return () => clearTimeout(id)
  }, [setOpen])
  return (
    // Looks like the app still loading (the app's outline, like the boot splash), not like a dialog.
    <AppShellSkeleton />
  )
}

const readCardShown = () => {
  try {
    return sessionStorage.getItem(TRIAL_CARD_SHOWN_KEY) === '1'
  } catch {
    return false
  }
}

const markCardShown = () => {
  try {
    sessionStorage.setItem(TRIAL_CARD_SHOWN_KEY, '1')
  } catch {
    // Private mode: the screen may show again after a reload.
  }
}

/** Mounted once in the app shell: loads the sandbox status and shows the sandbox screens. */
const SandboxOverlays = () => {
  const load = useSandboxStore((s) => s.load)
  const status = useSandboxStore((s) => s.status)
  const viewOnly = useSandboxStore((s) => s.viewOnly)
  // The trial-ended screen stays off the Upgrade page, so a view-only trial can upgrade.
  const onUpgradePage = useRouterState({
    select: (s) => s.location.pathname === '/upgrade',
  })
  // Talk to sales opened the AI Assistant for one page (the Upgrade page): leaving it closes the assistant.
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  useEffect(() => {
    closeSalesChatOffPage(pathname)
  }, [pathname])
  const progressOpen = useSandboxStore((s) => s.progressOpen)
  const confirmCreateOpen = useSandboxStore((s) => s.confirmCreateOpen)
  const chooserOpen = useSandboxStore((s) => s.chooserOpen)
  const isAuthenticated = authUserStore((s) => s.isAuthenticated)
  const switchTo = useSandboxStore((s) => s.switchTo)
  const preparingOpen = useSandboxStore((s) => s.preparingOpen)
  const setOpen = useSandboxStore((s) => s.setOpen)
  const navigate = useNavigate()
  const routingSignIn = useSandboxStore((s) => s.routingSignIn)
  const lockedCover = useSandboxStore((s) => s.lockedCover)

  const tenantId = authUserStore((s) => s.session?.tenantId)
  useEffect(() => {
    if (isAuthenticated) void load()
  }, [isAuthenticated, tenantId, load])

  // The trial-ended screen shows once per sign-in. Marked as shown when it appears; once it is left (See what you
  // built, Upgrade now, Talk to sales), it does not come back in this tab, also not after a reload.
  // Admins only: the card is about choosing a plan, which only an admin can do. Other users go straight to the
  // view-only app; the top-bar chip and the locked buttons tell them to ask their admin.
  const canUpgrade = useCanUpgrade()
  const [endedCardDone, setEndedCardDone] = useState(() => readCardShown())
  const endedCardOpen = Boolean(
    status?.locked &&
    canUpgrade &&
    !viewOnly &&
    !onUpgradePage &&
    !endedCardDone,
  )
  useEffect(() => {
    if (endedCardOpen) markCardShown()
    else if (readCardShown()) setEndedCardDone(true)
  }, [endedCardOpen])

  // A full-screen card (trial ended, sign-in routing, sandbox progress…) is never half hidden under a side panel:
  // Ask AI and the API Playground close while one shows.
  const fullScreenCard =
    (isAuthenticated && (routingSignIn || lockedCover)) ||
    endedCardOpen ||
    preparingOpen ||
    chooserOpen ||
    confirmCreateOpen ||
    progressOpen
  useEffect(() => {
    if (!fullScreenCard) return
    if (useAskAIStore.getState().isOpen) useAskAIStore.getState().close()
    if (usePlaygroundStore.getState().isOpen)
      usePlaygroundStore.getState().close()
  }, [fullScreenCard])

  // Right after sign-up the first call can run before the workspace exists and come back empty. Keep asking
  // (every 5 s, for up to 2 minutes) until the status arrives, so the trial chip and Upgrade show up.
  const hasStatus = status != null
  useEffect(() => {
    if (!isAuthenticated || hasStatus) return
    let tries = 0
    const id = setInterval(() => {
      tries += 1
      if (tries > 24) clearInterval(id)
      else void load()
    }, 5000)
    return () => clearInterval(id)
  }, [isAuthenticated, hasStatus, load])

  // Keep the days-left chip honest on long sessions.
  useEffect(() => {
    if (!isAuthenticated) return
    const id = setInterval(() => void load(), 30 * 60_000)
    return () => clearInterval(id)
  }, [isAuthenticated, load])

  // An App that has a sandbox (Sandbox picked at sign-up) never locks navigation for the first-run setup. Covers the
  // very first load, before the setup mode is remembered for this tenant.
  const environment = status?.environment
  const setupMode = setupModeOf(status)
  const restrictNavigation = useSetupStore(
    (s) => s.restrictNavigationUntilApSetup,
  )
  useEffect(() => {
    if (setupMode === 'optional' && restrictNavigation)
      useSetupStore.getState().setRestrictNavigationUntilApSetup(false)
  }, [setupMode, restrictNavigation])

  // App: once the wizard is closed again (Do it later, or left from the sidebar), a setup that is put off counts as
  // configured again, as on a fresh load (starting the wizard clears it).
  const apWizardOpen = useSetupStore((s) => s.isSetupStarted)
  const apCompleted = useSetupStore((s) => s.isApSetUpCompleted)
  const sessionConfiguration = authUserStore((s) => s.session?.configuration)
  useEffect(() => {
    if (!environment || apWizardOpen || apCompleted) return
    if (isSetupPostponed(sessionConfiguration))
      useSetupStore.getState().setisApSetUpCompleted(true)
  }, [environment, apWizardOpen, apCompleted, sessionConfiguration])

  // Not configured yet and "AI Document Management" was picked at Activate: open the DMS folder setup, not the
  // Accounts Payable setup that an unconfigured workspace shows by default. Sandbox, and an App without a sandbox;
  // in an App with a sandbox the popup asks instead.
  // Runs once per workspace load, so leaving the setup with the sidebar still works (as for Accounts Payable).
  const chosenSetup = status?.chosenSetup
  const configuration = authUserStore((s) => s.session?.configuration)
  const dmsStarted = useDmsSetupStore((s) => s.isSetupStarted)
  const dmsDone = useDmsSetupStore((s) => s.isSetupCompleted)
  const dmsLaunchedFor = useRef('')
  const apCheck = useApSetupCheck()
  useEffect(() => {
    if (setupMode !== 'required') return
    if (chosenSetup !== 'dms' || String(configuration) !== '0') return
    // A DMS folder or AP workflow that already exists means there is nothing to set up.
    if (!apCheck.checked || apCheck.configured) return
    if (dmsStarted || dmsDone || !status) return
    if (dmsLaunchedFor.current === status.tenantId) return
    dmsLaunchedFor.current = status.tenantId
    launchSetup('dms', () => void navigate({ replace: true, to: '/' }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    setupMode,
    chosenSetup,
    configuration,
    dmsStarted,
    dmsDone,
    status?.tenantId,
    apCheck.checked,
    apCheck.configured,
  ])

  // Onboarding picked "start in Sandbox": create (or open) the sandbox from the App, then start the chosen setup
  // inside the sandbox. Each step runs once; the keys carry it over the page reloads of the switch.
  useEffect(() => {
    if (!status) return
    if (environment === 'live' && flag.get(START_IN_SANDBOX_KEY) === '1') {
      flag.set(START_IN_SANDBOX_KEY, null)
      // The sandbox was started when "Sandbox" was picked in onboarding: open it if it is ready, else wait for it.
      if (status.canSwitch) void switchTo('sandbox')
      else if (status.canCreateSandbox) setOpen({ preparingOpen: true })
      return
    }
    // Sandbox: the setup chosen before the switch. App without a sandbox: onboarding picked App, which went live and
    // switched here. The setup saved at Activate wins over this browser flag (an old flag from an earlier sign-up
    // must not start Accounts Payable when AI Document Management was picked).
    // App with a sandbox: the flag is dropped; the first-setup popup asks instead. Sandbox: the popup asks too, and
    // keeps the flag as its AP/DMS choice when the App's saved answer is unknown.
    if (setupMode === 'required') {
      const pending = takePendingSetup()
      const choice = status.chosenSetup ?? pending
      if (pending && choice)
        launchSetup(choice, () => void navigate({ replace: true, to: '/' }))
    } else if (setupMode === 'optional' && environment !== 'sandbox')
      takePendingSetup()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [environment, setupMode, status?.canSwitch, status?.canCreateSandbox])

  // Also while a trial that ended last time is loading again, so its landing page does not flash before the card.
  if (isAuthenticated && (routingSignIn || lockedCover))
    return <SignInRoutingScreen />
  if (!status) return null
  return (
    <>
      <SwitchingBar />
      {endedCardOpen &&
        (status.environment === 'sandbox' ? (
          <SandboxEndedScreen />
        ) : (
          <TrialEndedScreen />
        ))}
      {!status.locked && !viewOnly && !onUpgradePage && <AppSetupPrompt />}
      {status.locked && <ViewOnlyHint />}
      {preparingOpen && <GettingReadyScreen />}
      {chooserOpen && <EnvChooser />}
      {confirmCreateOpen && !progressOpen && <ConfirmCreateScreen />}
      {progressOpen && <CreateProgressScreen />}
      <BackgroundCreateWatcher />
      <PushToAppDialog />
      <PushAllDialog />
    </>
  )
}

export default SandboxOverlays
