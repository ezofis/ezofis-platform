import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import type { WorkflowRequestDraftSummary } from '@/api/v6/workflowRequestDrafts'
import Badge from '@/components/base/Badge'
import Button from '@/components/base/button/Button'
import EmptyState from '@/components/base/EmptyState'
import { AnimateSlideUp, AnimateStagger } from '@/components/common/animations'
import { PortalWorkflowCardsSkeleton } from './PortalLayoutSkeleton'

type Props = {
  canCreate: boolean
  drafts: WorkflowRequestDraftSummary[]
  error: string
  loading: boolean
  workflowNames: Map<string, string>
  onDeleteDraft: (draft: WorkflowRequestDraftSummary) => Promise<void>
  onNewSubmission: () => void
  onOpenDraft: (draft: WorkflowRequestDraftSummary) => void
}

// Landing page of a "New Submission Only" portal: the user's unfinished drafts
// and a way to start a new submission, instead of the dashboard.
const PortalDraftLanding = ({
  canCreate,
  drafts,
  error,
  loading,
  workflowNames,
  onDeleteDraft,
  onNewSubmission,
  onOpenDraft,
}: Props) => {
  const { i18n, t } = useLingui()
  const [deletingId, setDeletingId] = useState<string | null>(null)

  const handleDelete = async (draft: WorkflowRequestDraftSummary) => {
    setDeletingId(draft.id)
    try {
      await onDeleteDraft(draft)
    } finally {
      setDeletingId(null)
    }
  }

  const savedAt = (value: string) => {
    const date = new Date(value)
    if (Number.isNaN(date.getTime())) return ''
    return date.toLocaleString(i18n.locale, {
      dateStyle: 'medium',
      timeStyle: 'short',
    })
  }

  return (
    <div className='mx-auto flex w-full max-w-3xl flex-col gap-5 px-4 py-6 sm:px-6'>
      <div className='flex flex-wrap items-center justify-between gap-3'>
        <div>
          <h1 className='text-18 font-semibold text-gray-13'>
            {t`Your drafts`}
          </h1>
          <p className='text-13 text-gray-10'>
            {t`Pick up where you left off, or start a new submission.`}
          </p>
        </div>
        {canCreate ? (
          <Button
            icon='lucide:plus'
            label={t`New Submission`}
            onClick={onNewSubmission}
          />
        ) : null}
      </div>

      {loading ? (
        <PortalWorkflowCardsSkeleton />
      ) : error ? (
        <div className='rounded-xl border border-gray-4 bg-surface p-5 text-13 text-red-11'>
          {t`Couldn't load your drafts.`} {error}
        </div>
      ) : drafts.length === 0 ? (
        <EmptyState
          description={t`Anything you start and don't submit is saved here.`}
          icon='lucide:file-pen-line'
          primaryActionLabel={canCreate ? t`New Submission` : undefined}
          title={t`No drafts`}
          onPrimaryAction={canCreate ? onNewSubmission : undefined}
        />
      ) : (
        <AnimateStagger className='flex flex-col divide-y divide-gray-3 rounded-xl border border-gray-4 bg-surface px-4'>
          {drafts.map((draft) => {
            const name =
              workflowNames.get(String(draft.workflowId)) || t`Submission`
            const when = savedAt(draft.updatedAt)
            const deleting = deletingId === draft.id
            return (
              <AnimateSlideUp key={draft.id}>
                <div className='flex flex-wrap items-center gap-3 py-3.5 sm:flex-nowrap'>
                  <div className='flex min-w-0 flex-1 flex-col gap-0.5'>
                    <span className='truncate text-14 font-semibold text-gray-13'>
                      {name}
                    </span>
                    {when ? (
                      <span className='text-12 text-gray-10'>
                        {t`Last saved ${when}`}
                      </span>
                    ) : null}
                  </div>
                  <div className='flex shrink-0 items-center gap-2'>
                    <Badge color='orange' label={t`Draft`} />
                    <Button
                      color='gray'
                      disabled={deleting}
                      label={t`Resume`}
                      size='sm'
                      variant='outline'
                      onClick={() => onOpenDraft(draft)}
                    />
                    <Button
                      color='gray'
                      label={t`Delete`}
                      loading={deleting}
                      size='sm'
                      variant='ghost'
                      onClick={() => void handleDelete(draft)}
                    />
                  </div>
                </div>
              </AnimateSlideUp>
            )
          })}
        </AnimateStagger>
      )}
    </div>
  )
}

export default PortalDraftLanding
