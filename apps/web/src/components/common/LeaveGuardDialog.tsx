import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import Icon from '@/components/base/icon/Icon'
import Modal from '@/components/base/Modal'
import useLeaveGuardStore from '@/stores/useLeaveGuardStore'

/** "Save changes before leaving?" — shown when a guarded builder / setup page has unsaved changes. */
export default function LeaveGuardDialog() {
  const { t } = useLingui()
  const pending = useLeaveGuardStore((state) => state.pending)
  const changeCount = useLeaveGuardStore((state) => state.changeCount)
  const guard = useLeaveGuardStore((state) => state.guard)
  const cancel = useLeaveGuardStore((state) => state.cancel)
  const [isSaving, setIsSaving] = useState(false)

  const itemName = guard?.getItemName?.()?.trim() || ''
  const isNew = guard?.isNew?.() ?? false

  const leave = () => {
    const proceed = useLeaveGuardStore.getState().pending
    useLeaveGuardStore.setState({ pending: null })
    proceed?.()
  }

  const saveAndLeave = async () => {
    const { guard } = useLeaveGuardStore.getState()
    if (!guard) return leave()
    setIsSaving(true)
    try {
      const saved = await guard.save()
      if (saved) leave()
    } finally {
      setIsSaving(false)
    }
  }

  const discardAndLeave = () => {
    useLeaveGuardStore.getState().guard?.discard?.()
    leave()
  }

  const description = itemName
    ? isNew
      ? t`It has not been saved yet. Save it now, or leave and lose what you entered.`
      : t`You changed it since it was last saved. Save the changes now, or leave and lose them.`
    : changeCount === 1
      ? t`You have 1 unsaved change on this screen. If you don't save, it will be lost.`
      : t`You have ${changeCount} unsaved changes on this screen. If you don't save, they'll be lost.`

  return (
    <Modal
      opened={Boolean(pending)}
      width={520}
      onClose={() => {
        if (!isSaving) cancel()
      }}
    >
      <div
        aria-describedby='leave-guard-desc'
        aria-labelledby='leave-guard-title'
        className='animate-in fade-in zoom-in-95 flex flex-col overflow-hidden rounded-xl duration-200'
        role='alertdialog'
      >
        <div className='flex items-start gap-3.5 px-6 pt-6 pb-5'>
          <span className='flex size-11 shrink-0 items-center justify-center rounded-xl bg-orange-2 text-orange-11 ring-4 ring-orange-1'>
            <Icon className='size-5' name='lucide:save' />
          </span>
          <div className='min-w-0 flex-1'>
            <div className='flex items-start justify-between gap-3'>
              <h3
                className='pt-0.5 text-base font-semibold text-gray-13'
                id='leave-guard-title'
              >
                {isNew
                  ? t`Save before you leave?`
                  : t`Save your changes before you leave?`}
              </h3>
              <IconButton
                ariaLabel={t`Close`}
                color='gray'
                disabled={isSaving}
                icon='lucide:x'
                size='sm'
                variant='ghost'
                onClick={cancel}
              />
            </div>
            <p
              className='mt-1 text-13 leading-relaxed text-gray-11'
              id='leave-guard-desc'
            >
              {description}
            </p>
            {itemName ? (
              <div className='mt-3 inline-flex max-w-full items-center gap-2 rounded-lg border border-gray-3 bg-gray-1 px-2.5 py-1.5'>
                <Icon
                  className='size-4 shrink-0 text-primary-9'
                  name='lucide:file-pen-line'
                />
                <span className='truncate text-13 font-medium text-gray-12'>
                  {itemName}
                </span>
                <span className='shrink-0 rounded-full bg-gray-3 px-1.5 py-px text-[10px] font-bold tracking-wider text-gray-11 uppercase'>
                  {isNew ? t`Not saved` : t`Unsaved changes`}
                </span>
              </div>
            ) : null}
          </div>
        </div>

        <div className='flex items-center justify-between gap-3 border-t border-gray-3 bg-gray-1 px-6 py-3.5'>
          <Button
            color='red'
            disabled={isSaving}
            icon='lucide:log-out'
            label={t`Leave without saving`}
            variant='ghost'
            onClick={discardAndLeave}
          />
          <div className='flex items-center gap-2'>
            <Button
              color='gray'
              disabled={isSaving}
              label={t`Keep editing`}
              variant='outline'
              onClick={cancel}
            />
            <Button
              disabled={isSaving}
              icon='lucide:save'
              label={isSaving ? t`Saving…` : t`Save and leave`}
              loading={isSaving}
              onClick={() => void saveAndLeave()}
            />
          </div>
        </div>
      </div>
    </Modal>
  )
}
