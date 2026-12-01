import { useLingui } from '@lingui/react/macro'
import { useLocation } from '@tanstack/react-router'
import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { getRepositoriesQueryOptions } from '@/api/folders/queries'
import { getUsersUncancelled } from '@/api/v6/user'
import workflowsApiV6 from '@/api/v6/workflows'
import Icon from '@/components/base/icon/Icon'
import useSandboxStore from '@/features/sandbox/useSandboxStore'
import { queryClient } from '@/lib/tanstack-query/queryClient'
import useApSetupOffer from '@/pages/dashboard/workflows/accounts-payable/hooks/useApSetupOffer'
import { AP_SETUP_WORKFLOW_NAME } from '@/pages/dashboard/workflows/accounts-payable/utils/apSetupStatus'
import documentApprovalPayloads from '@/pages/dashboard/workflows/document-approval/documentApprovalPayloads.json'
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

// Both the AP and the DMS setup create this workflow by themselves; it does not count as "Configure a workflow".
const SHARED_SETUP_WORKFLOW =
  documentApprovalPayloads.workflowPayload.settings.general.name.toLowerCase()

/**
 * Detects steps the app already knows are done, for the current tenant: onboarding (AP or DMS
 * setup) finished, a workflow or folder of your own, more than one user. Checks again on
 * every page change and when the panel opens, until each step is done.
 */
const useAutoDetect = (owner: string) => {
  const markDone = useSetupGuideStore((s) => s.markDone)
  const loadedOwner = useSetupGuideStore((s) => s.owner)
  const open = useSetupGuideStore((s) => s.open)
  const { pathname } = useLocation()
  const dmsDone = useDmsSetupStore((s) => s.isSetupCompleted)
  const ready = loadedOwner === owner && Boolean(owner)

  useEffect(() => {
    if (!ready) return
    // Not from the AP setup's "completed" flag: it comes from the session's "first setup finished", which the DMS
    // setup sets too. The workflow step is detected from the workspace's workflows below.
    if (dmsDone) markDone('dms')
  }, [dmsDone, markDone, ready])

  useEffect(() => {
    if (!ready) return
    const done = useSetupGuideStore.getState().done
    const need = (id: string) => !done.includes(id)
    let alive = true
    const mark = (id: string) => alive && markDone(id)

    if (need('workflow') || need('dms'))
      void workflowsApiV6
        .getWorkflows({ skipCancellation: true })
        .then(async ({ data }) => {
          const names = (data?.items ?? []).map(
            (w) => w.name?.trim().toLowerCase() ?? '',
          )
          if (
            need('workflow') &&
            names.some((n) => n !== SHARED_SETUP_WORKFLOW)
          )
            mark('workflow')
          if (!need('dms')) return
          // Each AP setup makes one folder of its own ("Accounts Payable", "Accounts Payable 2", ...); any folder
          // beyond those was made by the user.
          const apSetups = names.filter((n) =>
            AP_SETUP_WORKFLOW_NAME.test(n),
          ).length
          const folders = await queryClient.fetchQuery({
            ...getRepositoriesQueryOptions(),
            staleTime: 0,
          })
          if (folders.length > apSetups) mark('dms')
        })
        .catch(() => undefined)
    if (need('team'))
      void getUsersUncancelled().then(({ data }) => {
        if (data.length > 1) mark('team')
      })
    return () => {
      alive = false
    }
  }, [markDone, open, pathname, ready])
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
  const steps = isSandbox ? SANDBOX_STEPS : LIVE_STEPS
  const canSee = Boolean(status) && isAdminRole(role)

  const { load } = guide
  useEffect(() => {
    if (canSee) load(tenantId, userId, serverSteps)
  }, [canSee, load, serverSteps, tenantId, userId])

  useAutoDetect(canSee ? owner : '')
  // "Configure a workflow" also offers the guided AP setup until it has been run (checked only while that step shows).
  const apSetup = useApSetupOffer(
    canSee && guide.open && !guide.done.includes('workflow'),
  )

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
  if (!canSee || !owner || guide.owner !== owner || (!current && !guide.open))
    return null

  const go = (step: SetupStep) => {
    if (!step.action) return
    openSettingsPage(step.action.page)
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
                      {step.id === 'workflow' && apSetup.available && (
                        <div className='sg-tip'>
                          <p>
                            {t`Do you want to automate Accounts Payable? The AP agent reads your invoices and matches them to purchase orders.`}
                          </p>
                          <button
                            className='sg-primary'
                            type='button'
                            onClick={() => {
                              apSetup.start()
                              guide.setMinimised(true)
                            }}
                          >
                            {t`Set up AP automation`}
                          </button>
                        </div>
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
