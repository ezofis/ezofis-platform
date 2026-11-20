import { Icon } from '@iconify/react'
import { useLingui } from '@lingui/react/macro'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import Modal from '@/components/base/Modal'

type Props = {
  /** Never saved yet (not in the workflow list), rather than an existing workflow with unsaved changes. */
  isNew: boolean
  opened: boolean
  /** The save is running: the buttons wait for it. */
  saving: boolean
  workflowName: string
  onKeepEditing: () => void
  onLeave: () => void
  onSaveAndLeave: () => void
}

/**
 * Asked when the person goes back from the workflow builder with changes that are not saved: a new workflow (not in the workflow
 * list until its first save) or an existing one changed since it was opened or last saved.
 */
const LeaveWorkflowDialog = ({
  isNew,
  opened,
  saving,
  workflowName,
  onKeepEditing,
  onLeave,
  onSaveAndLeave,
}: Props) => {
  const { t } = useLingui()
  const name = workflowName.trim() || t`Untitled workflow`
  return (
    <Modal
      opened={opened}
      width={520}
      onClose={saving ? () => {} : onKeepEditing}
    >
      <div
        aria-describedby='leave-workflow-desc'
        aria-labelledby='leave-workflow-title'
        className='animate-in fade-in zoom-in-95 flex flex-col overflow-hidden rounded-xl duration-200'
        role='alertdialog'
      >
        <div className='flex items-start gap-3.5 px-6 pt-6 pb-5'>
          <span className='flex size-11 shrink-0 items-center justify-center rounded-xl bg-orange-2 text-orange-11 ring-4 ring-orange-1'>
            <Icon className='size-5' icon='lucide:save' />
          </span>
          <div className='min-w-0 flex-1'>
            <div className='flex items-start justify-between gap-3'>
              <h3
                className='pt-0.5 text-base font-semibold text-gray-13'
                id='leave-workflow-title'
              >
                {isNew
                  ? t`Save this workflow before you leave?`
                  : t`Save your changes before you leave?`}
              </h3>
              <IconButton
                color='gray'
                disabled={saving}
                icon='lucide:x'
                size='sm'
                variant='ghost'
                onClick={onKeepEditing}
              />
            </div>
            <p
              className='mt-1 text-13 leading-relaxed text-gray-11'
              id='leave-workflow-desc'
            >
              {isNew
                ? t`It is not in your workflow list yet. Save it now, or leave and lose the steps you added.`
                : t`You changed this workflow since it was last saved. Save the changes now, or leave and lose them.`}
            </p>
            <div className='mt-3 inline-flex max-w-full items-center gap-2 rounded-lg border border-gray-3 bg-gray-1 px-2.5 py-1.5'>
              <Icon
                className='size-4 shrink-0 text-primary-9'
                icon='lucide:workflow'
              />
              <span className='truncate text-13 font-medium text-gray-12'>
                {name}
              </span>
              <span className='shrink-0 rounded-full bg-gray-3 px-1.5 py-px text-[10px] font-bold tracking-wider text-gray-11 uppercase'>
                {isNew ? t`Not saved` : t`Unsaved changes`}
              </span>
            </div>
          </div>
        </div>
        <div className='flex items-center justify-between gap-3 border-t border-gray-3 bg-gray-1 px-6 py-3.5'>
          <Button
            color='red'
            disabled={saving}
            icon='lucide:log-out'
            label={t`Leave without saving`}
            variant='ghost'
            onClick={onLeave}
          />
          <div className='flex items-center gap-2'>
            <Button
              color='gray'
              disabled={saving}
              label={t`Keep editing`}
              variant='outline'
              onClick={onKeepEditing}
            />
            <Button
              disabled={saving}
              icon='lucide:save'
              label={saving ? t`Saving…` : t`Save and leave`}
              loading={saving}
              onClick={onSaveAndLeave}
            />
          </div>
        </div>
      </div>
    </Modal>
  )
}

export default LeaveWorkflowDialog
