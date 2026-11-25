import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import type { WorkflowRequestDraftSummary } from '@/api/v6/workflowRequestDrafts'
import Badge from '@/components/base/Badge'
import Button from '@/components/base/button/Button'
import EmptyState from '@/components/base/EmptyState'
import Icon from '@/components/base/icon/Icon'
import Menu from '@/components/base/menu/Menu'
import MenuItem from '@/components/base/menu/MenuItem'
import { AnimateSlideUp, AnimateStagger } from '@/components/common/animations'
import { workflowDotClass } from '@/pages/requests/utils/workflowColors'
import cn from '@/utils/cn'
import {
  portalWorkflowIcon,
  portalWorkflowKind,
  portalWorkflowLabel,
  type PortalWorkflowSummary,
  workflowDescriptionFallback,
} from '../helpers/portalWorkflows'
import { PortalWorkflowCardsSkeleton } from './PortalLayoutSkeleton'

type Props = {
  canCreate: boolean
  drafts: WorkflowRequestDraftSummary[]
  error: string
  loading: boolean
  workflowNames: Map<string, string>
  /** Workflows shown as cards under the drafts; a click starts a new submission. */
  workflows: PortalWorkflowSummary[]
  onDeleteDraft: (draft: WorkflowRequestDraftSummary) => Promise<void>
  onNewSubmission: () => void
  onOpenDraft: (draft: WorkflowRequestDraftSummary) => void
  onStartWorkflow: (workflowId: string) => void
}

// Landing page of a "New Submission Only" portal: the user's unfinished drafts
// and a way to start a new submission, instead of the dashboard.
const PortalDraftLanding = ({
  canCreate,
  drafts,
  error,
  loading,
  workflowNames,
  workflows,
  onDeleteDraft,
  onNewSubmission,
  onOpenDraft,
  onStartWorkflow,
}: Props) => {
  const { i18n, t } = useLingui()
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const startable = workflows.filter((wf) => wf.canCreate !== false)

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
        {canCreate && startable.length > 1 ? (
          // Pick the workflow right on the button, as the in-app "New" menu does.
          <Menu
            position='bottom-end'
            target={<Button icon='lucide:plus' label={t`New Submission`} />}
            width={260}
            withinPortal
          >
            <p className='px-3 pt-2 pb-1 text-11 font-semibold tracking-wider text-gray-9 uppercase'>
              {t`New submission in`}
            </p>
            {startable.map((workflow) => (
              <MenuItem
                key={workflow.id}
                label={portalWorkflowLabel(workflow)}
                leftSection={
                  <span
                    className={cn(
                      'size-2 rounded-full',
                      workflowDotClass(workflow.id),
                    )}
                  />
                }
                onClick={() => onStartWorkflow(String(workflow.id))}
              />
            ))}
          </Menu>
        ) : canCreate ? (
          <Button
            icon='lucide:plus'
            label={t`New Submission`}
            onClick={() =>
              startable.length === 1
                ? onStartWorkflow(String(startable[0].id))
                : onNewSubmission()
            }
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

      {canCreate && startable.length > 0 ? (
        <div className='flex flex-col gap-3'>
          <h2 className='text-15 font-semibold text-gray-13'>
            {t`Start a new submission`}
          </h2>
          <AnimateStagger
            className='grid grid-cols-1 gap-4 sm:grid-cols-2'
            staggerDelay={0.06}
          >
            {startable.map((workflow, index) => {
              const name = portalWorkflowLabel(workflow)
              const kind = portalWorkflowKind(name)
              return (
                <AnimateSlideUp key={workflow.id}>
                  <button
                    type='button'
                    className={cn(
                      'flex h-full w-full flex-col gap-3 rounded-xl border border-gray-4 bg-surface p-4 text-left shadow-2xs transition',
                      'hover:border-primary-6 hover:shadow-xs active:scale-[0.99]',
                    )}
                    onClick={() => onStartWorkflow(String(workflow.id))}
                  >
                    <div className='flex items-start justify-between gap-3'>
                      <div className='flex min-w-0 items-start gap-3'>
                        <span className='flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary-3 text-primary-11'>
                          <Icon
                            className='size-5'
                            name={portalWorkflowIcon(index)}
                          />
                        </span>
                        <div className='min-w-0 truncate pt-1.5 text-15 font-semibold text-gray-13'>
                          {name}
                        </div>
                      </div>
                      <span
                        className={cn(
                          'inline-flex h-6 shrink-0 items-center rounded-full px-2.5 text-11 font-semibold tracking-wide uppercase',
                          kind === 'upload'
                            ? 'bg-green-3 text-green-11'
                            : 'bg-primary-3 text-primary-11',
                        )}
                      >
                        {kind === 'upload' ? t`Upload` : t`Form`}
                      </span>
                    </div>
                    <p className='line-clamp-2 min-h-10 text-13 text-gray-10'>
                      {workflow.description ||
                        workflowDescriptionFallback(name)}
                    </p>
                    <div className='mt-auto flex items-center justify-end border-t border-gray-3 pt-3'>
                      <span className='inline-flex items-center text-13 font-semibold text-primary-11'>
                        {t`Start`}
                        <Icon
                          className='ml-1 size-4'
                          name='lucide:arrow-right'
                        />
                      </span>
                    </div>
                  </button>
                </AnimateSlideUp>
              )
            })}
          </AnimateStagger>
        </div>
      ) : null}
    </div>
  )
}

export default PortalDraftLanding
