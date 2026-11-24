import { useLingui } from '@lingui/react/macro'
import type { WorkflowRequestDraftSummary } from '@/api/v6/workflowRequestDrafts'
import Badge from '@/components/base/Badge'
import Button from '@/components/base/button/Button'
import EmptyState from '@/components/base/EmptyState'
import Icon from '@/components/base/icon/Icon'
import { AnimateSlideUp, AnimateStagger } from '@/components/common/animations'
import { PortalWorkflowCardsSkeleton } from './PortalLayoutSkeleton'

type Props = {
  canCreate: boolean
  drafts: WorkflowRequestDraftSummary[]
  error: string
  loading: boolean
  workflowNames: Map<string, string>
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
  onNewSubmission,
  onOpenDraft,
}: Props) => {
  const { i18n, t } = useLingui()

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
        <AnimateStagger className='flex flex-col gap-3'>
          {drafts.map((draft) => {
            const name =
              workflowNames.get(String(draft.workflowId)) || t`Submission`
            const when = savedAt(draft.updatedAt)
            return (
              <AnimateSlideUp key={draft.id}>
                <button
                  className='group flex w-full items-center gap-4 rounded-xl border border-gray-4 bg-surface p-4 text-left transition-colors hover:border-primary-7 hover:bg-gray-2 active:bg-gray-3'
                  type='button'
                  onClick={() => onOpenDraft(draft)}
                >
                  <span className='flex size-10 shrink-0 items-center justify-center rounded-lg bg-gray-3 text-gray-11'>
                    <Icon className='size-5' name='lucide:file-pen-line' />
                  </span>
                  <span className='flex min-w-0 flex-1 flex-col gap-1'>
                    <span className='flex items-center gap-2'>
                      <span className='truncate text-14 font-semibold text-gray-13'>
                        {name}
                      </span>
                      <Badge color='orange' label={t`Draft`} />
                    </span>
                    {when ? (
                      <span className='text-12 text-gray-10'>
                        {t`Last saved ${when}`}
                      </span>
                    ) : null}
                  </span>
                  <span className='flex items-center gap-1 text-13 font-medium text-primary-11'>
                    {t`Continue`}
                    <Icon
                      className='size-4 transition-transform group-hover:translate-x-0.5'
                      name='lucide:arrow-right'
                    />
                  </span>
                </button>
              </AnimateSlideUp>
            )
          })}
        </AnimateStagger>
      )}
    </div>
  )
}

export default PortalDraftLanding
