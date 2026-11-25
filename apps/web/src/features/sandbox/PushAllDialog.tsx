import { useLingui } from '@lingui/react/macro'
import { useEffect, useState } from 'react'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import Modal from '@/components/base/Modal'
import showToast from '@/components/base/toast/showToast'
import SuccessCelebration from '@/pages/dashboard/workflows/accounts-payable/components/setup/components/steps/step-four/components/SuccessCelebration'
import type { PushAllPreview, PushResult } from './api'
import { getPushAllPreview, pushAllToApp } from './api'
import useSandboxStore from './useSandboxStore'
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

  useEffect(() => {
    if (!open) return
    setPreview(null)
    setError('')
    void getPushAllPreview().then(({ data, error: e }) => {
      if (data) setPreview(data)
      else setError(e)
    })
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

  const push = async () => {
    setPushing(true)
    const { data, error: e } = await pushAllToApp()
    setPushing(false)
    if (!data) {
      setError(e)
      return
    }
    void loadItemStates('workflow', true)
    void loadItemStates('folder', true)
    void loadItemStates('form', true)
    // The App has setup now: Switch to App appears, Push everything goes away.
    void load()
    setOpen({ pushAllOpen: false })
    setDone(data)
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
            <p className='text-13 text-gray-10'>{t`Copy all new and changed setup from this sandbox to your live App.`}</p>
          </div>
        </div>

        {!preview && !error && (
          <p className='text-13 text-gray-10'>{t`Comparing your sandbox with App…`}</p>
        )}
        {preview && total === 0 && (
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
            disabled={!preview || total === 0}
            icon='lucide:rocket'
            label={total > 0 ? t`Push ${total} to App` : t`Push to App`}
            loading={pushing}
            onClick={() => void push()}
          />
        </div>
      </div>
    </Modal>
  )
}

PushAllDialog.displayName = 'PushAllDialog'
export default PushAllDialog
