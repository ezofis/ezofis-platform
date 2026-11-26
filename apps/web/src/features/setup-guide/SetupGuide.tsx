import { useLingui } from '@lingui/react/macro'
import { useNavigate } from '@tanstack/react-router'
import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { getUsersUncancelled } from '@/api/v6/user'
import Icon from '@/components/base/icon/Icon'
import useSandboxStore from '@/features/sandbox/useSandboxStore'
import useSetupStore from '@/pages/dashboard/workflows/accounts-payable/stores/useSetupStore'
import useDmsSetupStore from '@/pages/dashboard/workflows/document-repository/stores/useDmsSetupStore'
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
 * Detects steps the app already knows are done, for the current tenant:
 * onboarding (AP or DMS setup) finished, more than one user.
 */
const useAutoDetect = (isSandbox: boolean, tenantId: string) => {
  const markDone = useSetupGuideStore((s) => s.markDone)
  const loadedTenant = useSetupGuideStore((s) => s.tenantId)
  // Comes from session.configuration of the current tenant (set on every sign-in / session load).
  const apDone = useSetupStore((s) => s.isApSetUpCompleted)
  const dmsDone = useDmsSetupStore((s) => s.isSetupCompleted)
  const ready = loadedTenant === tenantId && Boolean(tenantId)

  useEffect(() => {
    if (!ready) return
    if (apDone) markDone(isSandbox ? 'workflow' : 'connect')
    if (dmsDone) markDone(isSandbox ? 'dms' : 'connect')
  }, [apDone, dmsDone, isSandbox, markDone, ready])

  useEffect(() => {
    if (!ready || useSetupGuideStore.getState().done.includes('team')) return
    let alive = true
    void getUsersUncancelled().then(({ data }) => {
      if (alive && data.length > 1) markDone('team')
    })
    return () => {
      alive = false
    }
  }, [markDone, ready])
}

/** Top bar: "Setup guide" pill with a progress ring; opens the floating checklist. */
const SetupGuide = () => {
  const { i18n, t } = useLingui()
  const navigate = useNavigate()
  const status = useSandboxStore((s) => s.status)
  const role = authUserStore((s) => s.session?.role)
  const guide = useSetupGuideStore()
  const apWizard = useSetupStore((s) => s.isSetupStarted)
  const dmsWizard = useDmsSetupStore((s) => s.isSetupStarted)
  const [expanded, setExpanded] = useState<null | string>(null)

  const tenantId = status?.tenantId ?? ''
  const isSandbox = status?.environment === 'sandbox'
  const steps = isSandbox ? SANDBOX_STEPS : LIVE_STEPS
  const canSee = Boolean(status) && isAdminRole(role)

  useEffect(() => {
    if (canSee) guide.loadTenant(tenantId)
  }, [canSee, guide, tenantId])

  useAutoDetect(isSandbox, canSee ? tenantId : '')

  const isDone = (s: SetupStep) =>
    Boolean(s.initiallyDone) || guide.done.includes(s.id)
  const doneCount = steps.filter(isDone).length
  const total = steps.length
  const current = steps.find((s) => !isDone(s))
  const openId = expanded ?? current?.id ?? null

  // Auto-open once per tenant on the first visit (trial App or sandbox), not over the setup wizard.
  const shouldAutoOpen =
    canSee &&
    guide.tenantId === tenantId &&
    !guide.dismissed &&
    !guide.autoOpened &&
    !guide.open &&
    !apWizard &&
    !dmsWizard &&
    Boolean(current) &&
    (isSandbox || Boolean(status?.isTrial))
  useEffect(() => {
    if (shouldAutoOpen) guide.openPanel(true)
  }, [guide, shouldAutoOpen])

  const progress = useMemo(
    () => (steps.length ? doneCount / steps.length : 0),
    [doneCount, steps.length],
  )

  if (!canSee) return null

  const go = (step: SetupStep) => {
    const action = step.action
    if (!action) return
    if (action.to === '/settings')
      void navigate({ search: { page: action.page }, to: '/settings' })
    else void navigate({ to: action.to })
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
            {steps.map((step) => {
              const done = isDone(step)
              const minutes = step.minutes ?? 0
              const open = !done && step.id === openId
              return (
                <li className={open ? 'sg-step open' : 'sg-step'} key={step.id}>
                  <button
                    className='sg-row'
                    disabled={done}
                    type='button'
                    onClick={() => setExpanded(step.id)}
                  >
                    <span className={done ? 'sg-dot done' : 'sg-dot'}>
                      {done && <Icon name='lucide:check' />}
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
            {!guide.dismissed && (
              <button className='sg-link' type='button' onClick={guide.dismiss}>
                {t`Don't show again`}
              </button>
            )}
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
