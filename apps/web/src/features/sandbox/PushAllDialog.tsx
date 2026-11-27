import { useLingui } from '@lingui/react/macro'
import { useEffect, useState } from 'react'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import Modal from '@/components/base/Modal'
import showToast from '@/components/base/toast/showToast'
import SuccessCelebration from '@/pages/dashboard/workflows/accounts-payable/components/setup/components/steps/step-four/components/SuccessCelebration'
import type { PushAllPreview, PushResult } from './api'
import { getPushAllPreview, getSandboxJob, goLive, pushAllToApp } from './api'
import useSandboxStore from './useSandboxStore'
import '@/features/license/license.css'
import './sandbox.css'

/**
 * "Push everything to App" (in a sandbox): shows how many workflows, folders and forms are new or changed compared with
 * the App, then copies all of them in one go. Setup only; App's documents and requests are not touched.
 */
const PushAllDialog = () => {
  const { t } = useLingui()
  const open = useSandboxStore((s) => s.pushAllOpen)
  const setOpen = useSandboxStore((s) => s.setOpen)
  const loadItemStates = useSandboxStore((s) => s.loadItemStates)
  const load = useSandboxStore((s) => s.load)
  const switchTo = useSandboxStore((s) => s.switchTo)
  const [done, setDone] = useState<null | PushResult>(null)
  const [preview, setPreview] = useState<null | PushAllPreview>(null)
  const [error, setError] = useState('')
  const [pushing, setPushing] = useState(false)
  // Sign-up sandbox without an App: the push creates the App first (go live), with a progress step.
  const preLive = useSandboxStore((s) => !!s.status?.preLive)
  const [step, setStep] = useState('')
  // First switch to App: which step of the loader is running (0 ready, 1 setup, 2 check, 3 open).
  const [phase, setPhase] = useState(0)

  useEffect(() => {
    if (!open) return
    // First time (no App yet): no popup, create the App straight away with a full-screen loader.
    if (preLive) {
      void goLiveNow()
      return
    }
    setPreview(null)
    setError('')
    void getPushAllPreview().then(({ data, error: e }) => {
      if (data) setPreview(data)
      else setError(e)
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const close = () => {
    if (!pushing) setOpen({ pushAllOpen: false })
  }

  const rows = preview
    ? [
        {
          changed: preview.changedWorkflows,
          icon: 'lucide:workflow',
          label: t`Workflows`,
          new: preview.newWorkflows,
        },
        {
          changed: preview.changedFolders,
          icon: 'lucide:folder',
          label: t`Folders`,
          new: preview.newFolders,
        },
        {
          changed: preview.changedForms,
          icon: 'lucide:file-text',
          label: t`Forms`,
          new: preview.newForms,
        },
      ]
    : []
  const total = rows.reduce((n, r) => n + r.new + r.changed, 0)

  /** Go live: starts creating the App, then follows the job until it is done (or failed). */
  const runGoLive = async (): Promise<null | PushResult> => {
    const started = await goLive()
    if (!started.data) {
      setError(started.error)
      return null
    }
    setPhase(1)
    // Up to 10 minutes; creating the App usually takes under a minute.
    for (let i = 0; i < 300; i += 1) {
      await new Promise((r) => setTimeout(r, 2000))
      const { data: job } = await getSandboxJob()
      if (!job || job.kind !== 'go-live') continue
      if (job.status === 'failed') {
        setError(job.error || t`Could not create your App. Please try again.`)
        return null
      }
      if (job.step) setStep(job.step)
      if (job.status === 'done')
        return {
          folders: preview?.newFolders ?? 0,
          forms: preview?.newForms ?? 0,
          notes: [],
          rows: 0,
          tables: 0,
          workflows: preview?.newWorkflows ?? 0,
        }
    }
    setError(
      t`Creating your App is taking longer than usual. Refresh the page in a few minutes.`,
    )
    return null
  }

  const push = async () => {
    setPushing(true)
    setError('')
    setStep('')
    let data: null | PushResult
    if (preLive) data = await runGoLive()
    else {
      const res = await pushAllToApp()
      data = res.data
      if (!data) setError(res.error)
    }
    setPushing(false)
    if (!data) return
    void loadItemStates('workflow', true)
    void loadItemStates('folder', true)
    void loadItemStates('form', true)
    // The App has setup now: Switch to App appears, Push everything goes away.
    void load()
    setOpen({ pushAllOpen: false })
    setDone(data)
  }

  /** First push (no App yet): create the App, tell the user, then open it. */
  const goLiveNow = async () => {
    if (pushing) return
    setPushing(true)
    setError('')
    setStep('')
    setPhase(0)
    const data = await runGoLive()
    if (!data) {
      setPushing(false)
      return
    }
    // Short pauses so each finished step is seen ticking off.
    setPhase(2)
    await new Promise((r) => setTimeout(r, 800))
    setPhase(3)
    showToast({
      message: t`Your App is ready. Switching now…`,
      variant: 'success',
    })
    // A moment to read the toast, then the App opens (the page reloads there).
    await new Promise((r) => setTimeout(r, 1500))
    const e = await switchTo('live')
    if (e) {
      setPushing(false)
      setOpen({ pushAllOpen: false })
      showToast({ message: e, variant: 'error' })
      void load()
    }
  }

  const goToApp = async () => {
    const e = await switchTo('live')
    if (e) showToast({ message: e, variant: 'error' })
  }

  if (done)
    return (
      <SuccessCelebration
        buttonIcon='lucide:arrow-up-right'
        buttonLabel={t`Go to App`}
        loadingLabel={t`Opening your App...`}
        title={t`Your setup is live!`}
        description={t`${done.workflows} workflows, ${done.folders} folders and ${done.forms} forms are now in your live App.
Your team can start working there. Later changes: ⋯ → Push to App on each item.`}
        onClose={() => setDone(null)}
        onCreateRequest={() => void goToApp()}
      />
    )

  if (preLive && open)
    return (
      <div aria-modal='true' className='sbx-full' role='dialog'>
        <div className='sbx-fcard sbx-ready'>
          {error ? (
            <>
              <div className='sbx-ic'>!</div>
              <h3>{t`We couldn't switch to your App`}</h3>
              <p>{error}</p>
              <div className='flex justify-center gap-2'>
                <Button
                  label={t`Stay in sandbox`}
                  variant='outline'
                  onClick={() => setOpen({ pushAllOpen: false })}
                />
                <Button
                  icon='lucide:rotate-cw'
                  label={t`Try again`}
                  onClick={() => void goLiveNow()}
                />
              </div>
            </>
          ) : (
            <>
              <span className='sbx-ready-spin' />
              <h3>{t`Switching to your App…`}</h3>
              <p>{t`Bringing your setup from the sandbox along. This takes a few moments.`}</p>
              <ol className='pay-steps sbx-switch-steps'>
                {[
                  {
                    label: t`Getting your App ready`,
                    note: t`Your workspace and users`,
                  },
                  {
                    label: t`Bringing over your setup`,
                    note: t`Folders, forms and workflows from the sandbox`,
                  },
                  {
                    label: t`Checking everything is in place`,
                    note: t`Nothing in the sandbox changes`,
                  },
                  { label: t`Opening your App`, note: '' },
                ].map((s, i) => {
                  const state =
                    i < phase ? 'done' : i === phase ? 'wait' : 'todo'
                  return (
                    <li className={state} key={s.label}>
                      <span className='pay-step-ic'>
                        {state === 'done' ? (
                          <Icon name='lucide:check' />
                        ) : state === 'wait' ? (
                          <span className='pay-spin sm' />
                        ) : null}
                      </span>
                      <div>
                        <b>{s.label}</b>
                        {s.note && <span>{s.note}</span>}
                      </div>
                    </li>
                  )
                })}
              </ol>
            </>
          )}
        </div>
      </div>
    )

  return (
    <Modal
      closeOnInteractOutside={!pushing}
      opened={open}
      width={480}
      onClose={close}
    >
      <div className='grid gap-4 p-5'>
        <div className='flex items-center gap-3'>
          <span className='sbx-pushall-ic'>
            <Icon name='lucide:rocket' />
          </span>
          <div>
            <h3 className='text-16 font-semibold text-gray-13'>{t`Push everything to App`}</h3>
            <p className='text-13 text-gray-10'>
              {preLive
                ? t`Create your live App with everything from this sandbox. Your App starts a 14-day free trial.`
                : t`Copy all new and changed setup from this sandbox to your live App.`}
            </p>
          </div>
        </div>

        {!preview && !error && (
          <p className='text-13 text-gray-10'>{t`Comparing your sandbox with App…`}</p>
        )}
        {pushing && step && (
          <p className='flex items-center gap-2 rounded-lg bg-gray-2 px-3 py-2 text-13 text-gray-11'>
            <span className='sbx-spin' />
            {step}…
          </p>
        )}
        {preview && total === 0 && !preLive && (
          <p className='rounded-lg bg-gray-2 px-3 py-2 text-13 text-gray-11'>
            {t`App already has everything from this sandbox. Nothing to push.`}
          </p>
        )}
        {preview && total > 0 && (
          <div className='grid gap-2 rounded-lg border border-gray-3 p-3'>
            {rows.map((r) => (
              <div
                className='flex items-center justify-between text-13'
                key={r.label}
              >
                <span className='flex items-center gap-2 text-gray-12'>
                  <Icon name={r.icon} />
                  {r.label}
                </span>
                <span className='text-gray-11'>
                  {r.new + r.changed === 0
                    ? t`nothing new`
                    : t`${r.new} new · ${r.changed} changed`}
                </span>
              </div>
            ))}
          </div>
        )}
        <p className='flex items-start gap-2 text-12 text-gray-10'>
          <Icon className='mt-0.5' name='lucide:shield-check' />
          {t`Only setup moves. Documents and requests in App stay as they are, and nothing in App is deleted.`}
        </p>
        {error && (
          <p className='rounded-lg bg-red-2 px-3 py-2 text-13 text-red-11'>
            {error}
          </p>
        )}
        <div className='flex justify-end gap-2'>
          <Button
            disabled={pushing}
            label={t`Cancel`}
            variant='outline'
            onClick={close}
          />
          <Button
            disabled={!preview || (total === 0 && !preLive)}
            icon='lucide:rocket'
            loading={pushing}
            label={
              preLive
                ? t`Go live`
                : total > 0
                  ? t`Push ${total} to App`
                  : t`Push to App`
            }
            onClick={() => void push()}
          />
        </div>
      </div>
    </Modal>
  )
}

PushAllDialog.displayName = 'PushAllDialog'
export default PushAllDialog
