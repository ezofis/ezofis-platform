import { useLingui } from '@lingui/react/macro'
import { useLocation, useNavigate } from '@tanstack/react-router'
import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { getRepositoriesQueryOptions } from '@/api/folders/queries'
import { getUsersUncancelled } from '@/api/v6/user'
import Icon from '@/components/base/icon/Icon'
import { isSetupPostponed } from '@/features/sandbox/firstSetup'
import {
  startFirstSetup,
  useApSetupOffer,
} from '@/features/sandbox/firstSetupActions'
import useSandboxStore from '@/features/sandbox/useSandboxStore'
import { queryClient } from '@/lib/tanstack-query/queryClient'
import useSetupStore from '@/pages/dashboard/workflows/accounts-payable/stores/useSetupStore'
import useDmsSetupStore from '@/pages/dashboard/workflows/document-repository/stores/useDmsSetupStore'
import { openSettingsPage } from '@/pages/settings/helpers/settingsNavigation'
import authUserStore from '@/stores/authUserStore'
import { isAdminRole } from '@/utils/sessionPermissions'
import type { SetupStep } from './steps'
import { LIVE_STEPS, SANDBOX_STEPS } from './steps'
import useSetupGuideStore from './useSetupGuideStore'
import './setup-guide.css'

/** Small progress ring for the header button. */
const Ring = ({ value }: { value: number }) => {
  const r = 7
  const c = 2 * Math.PI * r
  return (
    <svg
      className='sg-ring'
      height='18'
      viewBox='0 0 18 18'
      width='18'
      aria-hidden
    >
      <circle cx='9' cy='9' fill='none' r={r} strokeWidth='2.5' />
      <circle
        cx='9'
        cy='9'
        fill='none'
        r={r}
        strokeDasharray={c}
        strokeDashoffset={c * (1 - value)}
        strokeLinecap='round'
        strokeWidth='2.5'
        transform='rotate(-90 9 9)'
      />
    </svg>
  )
}

/**
 * Detects steps the app already knows are done, for the current tenant: onboarding (AP or DMS
 * setup) finished, a folder of your own, more than one user. Checks again on
 * every page change and when the panel opens, until each step is done.
 */
const useAutoDetect = (owner: string) => {
  const markDone = useSetupGuideStore((s) => s.markDone)
  const loadedOwner = useSetupGuideStore((s) => s.owner)
  const open = useSetupGuideStore((s) => s.open)
  const { pathname } = useLocation()
  // Comes from session.configuration of the current tenant (set on every sign-in / session load).
  // Put off for later (2) is not done: it must not tick "Configure a workflow" or change the folder count.
  const configuration = authUserStore((s) => s.session?.configuration)
  const apDone =
    useSetupStore((s) => s.isApSetUpCompleted) &&
    !isSetupPostponed(configuration)
  const dmsDone = useDmsSetupStore((s) => s.isSetupCompleted)
  const ready = loadedOwner === owner && Boolean(owner)

  useEffect(() => {
    if (!ready) return
    if (apDone) markDone('workflow')
    if (dmsDone) markDone('dms')
  }, [apDone, dmsDone, markDone, ready])

  useEffect(() => {
    if (!ready) return
    const done = useSetupGuideStore.getState().done
    const need = (id: string) => !done.includes(id)
    let alive = true
    const mark = (id: string) => alive && markDone(id)

    if (need('dms'))
      void queryClient
        .fetchQuery({ ...getRepositoriesQueryOptions(), staleTime: 0 })
        .then((folders) => {
          // The AP setup creates one folder of its own; any folder beyond it was made by the user.
          if (folders.length > (apDone ? 1 : 0)) mark('dms')
        })
        .catch(() => undefined)
    if (need('team'))
      void getUsersUncancelled().then(({ data }) => {
        if (data.length > 1) mark('team')
      })
    return () => {
      alive = false
    }
  }, [apDone, markDone, open, pathname, ready])
}

/** Top bar: "Setup guide" pill with a progress ring; opens the floating checklist. */
const SetupGuide = () => {
  const { i18n, t } = useLingui()
  const status = useSandboxStore((s) => s.status)
  const role = authUserStore((s) => s.session?.role)
  const userId = authUserStore((s) => s.session?.id) ?? ''
  // Saved on the server per user; comes with every /userSession (sign-in, refresh).
  const serverSteps = authUserStore((s) => s.session?.setupGuideSteps)
  const guide = useSetupGuideStore()
  const [expanded, setExpanded] = useState<null | string>(null)

  const tenantId = status?.tenantId ?? ''
  const owner = tenantId && userId ? `${tenantId}:${userId}` : ''
  const isSandbox = status?.environment === 'sandbox'
  const offerAp = useApSetupOffer()
  const navigate = useNavigate()
  const steps = useMemo(
    () =>
      isSandbox
        ? SANDBOX_STEPS
        : LIVE_STEPS.filter((s) => s.id !== 'ap' || offerAp),
    [isSandbox, offerAp],
  )
  const canSee = Boolean(status) && isAdminRole(role)

  const { load } = guide
  useEffect(() => {
    if (canSee) load(tenantId, userId, serverSteps)
  }, [canSee, load, serverSteps, tenantId, userId])

  useAutoDetect(canSee ? owner : '')

  const isDone = (s: SetupStep) =>
    Boolean(s.initiallyDone) || guide.done.includes(s.id)
  const doneCount = steps.filter(isDone).length
  const total = steps.length
  const current = steps.find((s) => !isDone(s))
  const openId = expanded ?? current?.id ?? null
  // Steps after "Configure a workflow" stay locked until that step is done.
  const workflowIndex = steps.findIndex((s) => s.id === 'workflow')
  const workflowDone = workflowIndex < 0 || isDone(steps[workflowIndex])
  const isLocked = (index: number) => !workflowDone && index > workflowIndex

  const progress = useMemo(
    () => (steps.length ? doneCount / steps.length : 0),
    [doneCount, steps.length],
  )

  // Everything done: the guide goes away (an open panel stays on "You're all set" until closed).
  // Trial ended (view only): every step creates something, so there is no guide.
  if (
    !canSee ||
    !owner ||
    status?.locked ||
    guide.owner !== owner ||
    (!current && !guide.open)
  )
    return null

  const go = (step: SetupStep) => {
    if (!step.action) return
    if (step.action.run === 'ap-setup') void startFirstSetup('ap', navigate)
    else if (step.action.page) openSettingsPage(step.action.page)
    guide.setMinimised(true)
  }

  const markDone = (step: SetupStep) => {
    guide.markDone(step.id)
    setExpanded(null)
  }

  const panel = guide.open ? (
    <section aria-label={t`Setup guide`} className='sg-panel' role='dialog'>
      <header className='sg-head'>
        <h2>
          {t`Setup guide`}
          <span>{t`${doneCount} of ${total}`}</span>
        </h2>
        <button
          aria-label={guide.minimised ? t`Expand` : t`Minimise`}
          title={guide.minimised ? t`Expand` : t`Minimise`}
          type='button'
          onClick={() => guide.setMinimised(!guide.minimised)}
        >
          <Icon
            name={guide.minimised ? 'lucide:maximize-2' : 'lucide:minimize-2'}
          />
        </button>
        <button
          aria-label={t`Close`}
          title={t`Close`}
          type='button'
          onClick={guide.close}
        >
          <Icon name='lucide:x' />
        </button>
      </header>
      <div className='sg-bar'>
        <span style={{ width: `${progress * 100}%` }} />
      </div>

      {!guide.minimised && (
        <>
          <ol className='sg-steps'>
            {steps.map((step, index) => {
              const done = isDone(step)
              const locked = !done && isLocked(index)
              const minutes = step.minutes ?? 0
              const open = !done && !locked && step.id === openId
              return (
                <li
                  key={step.id}
                  className={
                    open
                      ? 'sg-step open'
                      : locked
                        ? 'sg-step locked'
                        : 'sg-step'
                  }
                >
                  <button
                    className='sg-row'
                    disabled={done || locked}
                    type='button'
                    title={
                      locked
                        ? t`Complete "Configure a workflow" first`
                        : undefined
                    }
                    onClick={() => setExpanded(step.id)}
                  >
                    <span className={done ? 'sg-dot done' : 'sg-dot'}>
                      {done && <Icon name='lucide:check' />}
                      {locked && <Icon name='lucide:lock' />}
                    </span>
                    <span className={done ? 'sg-title done' : 'sg-title'}>
                      {i18n._(step.title)}
                    </span>
                    <span className='sg-meta'>
                      {done ? t`Done` : minutes ? t`~${minutes} min` : ''}
                    </span>
                  </button>
                  {open && (
                    <div className='sg-body'>
                      <p>{i18n._(step.description)}</p>
                      {step.bullets.length > 0 && (
                        <ul>
                          {step.bullets.map((b) => (
                            <li key={b.id}>{i18n._(b)}</li>
                          ))}
                        </ul>
                      )}
                      <div className='sg-actions'>
                        {step.action && (
                          <button
                            className='sg-primary'
                            type='button'
                            onClick={() => go(step)}
                          >
                            {i18n._(step.action.label)}
                          </button>
                        )}
                        <button
                          className='sg-link'
                          type='button'
                          onClick={() => markDone(step)}
                        >
                          {t`Mark as done`}
                        </button>
                      </div>
                    </div>
                  )}
                </li>
              )
            })}
          </ol>
          {!current && (
            <p className='sg-allset'>
              <Icon name='lucide:party-popper' />
              {t`You're all set. Nice work!`}
            </p>
          )}
          <footer className='sg-foot'>
            <span>
              {t`Reopen anytime from`} <b>{t`Setup guide`}</b>{' '}
              {t`in the header`}
            </span>
          </footer>
        </>
      )}
    </section>
  ) : null

  return (
    <>
      <button
        className='sg-btn mr-2 max-md:hidden'
        title={t`${doneCount} of ${total} steps done`}
        type='button'
        onClick={() =>
          guide.open && !guide.minimised ? guide.close() : guide.openPanel()
        }
      >
        {t`Setup guide`}
        <Ring value={progress} />
      </button>
      {panel && createPortal(panel, document.body)}
    </>
  )
}

export default SetupGuide
