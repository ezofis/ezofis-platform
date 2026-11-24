import { useLingui } from '@lingui/react/macro'
import { useMemo } from 'react'
import Icon from '@/components/base/icon/Icon'
import { AnimateSlideUp } from '@/components/common/animations'
import WorkflowSwitcher from '@/pages/requests/components/WorkflowSwitcher'
import {
  portalWorkflowLabel,
  type PortalWorkflowSummary,
} from '../helpers/portalWorkflows'
import PortalBackButton from './PortalBackButton'
import { PortalWorkflowCardsSkeleton } from './PortalLayoutSkeleton'

type PortalPickerProps = {
  loading?: boolean
  workflows: PortalWorkflowSummary[]
  onBack?: () => void
  onSelectWorkflow: (workflowId: string, workflowName: string) => void
}

export default function PortalPicker({
  loading,
  workflows,
  onBack,
  onSelectWorkflow,
}: PortalPickerProps) {
  const { t } = useLingui()
  // Workflows this user may start, as dropdown options (same picker as Requests)
  const options = useMemo(
    () =>
      workflows
        .filter((workflow) => workflow.canCreate !== false)
        .map((workflow) => ({
          id: String(workflow.id),
          name: portalWorkflowLabel(workflow),
        })),
    [workflows],
  )

  return (
    <div className='flex flex-col gap-5'>
      <AnimateSlideUp>
        {onBack ? <PortalBackButton onClick={onBack} /> : null}
      </AnimateSlideUp>

      <AnimateSlideUp
        className='flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between'
        delay={0.05}
      >
        <div className='min-w-0'>
          <h1 className='text-xl font-semibold text-gray-13 sm:text-2xl'>
            {t`New Submission`}
          </h1>
          <p className='mt-1 text-13 text-gray-10'>
            {t`Choose what you'd like to submit. We'll guide you through the rest.`}
          </p>
        </div>
        {options.length > 0 ? (
          <WorkflowSwitcher
            isAllWorkflows={false}
            value={null}
            workflows={options}
            pickOnly
            onSelect={(workflow) =>
              onSelectWorkflow(String(workflow.id), String(workflow.name || ''))
            }
          />
        ) : null}
      </AnimateSlideUp>

      {loading && workflows.length === 0 ? (
        <PortalWorkflowCardsSkeleton />
      ) : options.length === 0 ? (
        <AnimateSlideUp delay={0.1}>
          <div className='rounded-xl border border-gray-4 bg-surface p-10 text-center text-13 text-gray-9'>
            {t`You don't have permission to start a submission for these workflows.`}
          </div>
        </AnimateSlideUp>
      ) : (
        <AnimateSlideUp delay={0.1}>
          <div className='flex flex-col items-center gap-2 rounded-xl border border-dashed border-gray-5 bg-surface px-6 py-12 text-center'>
            <span className='flex size-10 items-center justify-center rounded-lg bg-primary-3 text-primary-11'>
              <Icon className='size-5' name='tabler:file-plus' />
            </span>
            <p className='text-14 font-semibold text-gray-13'>
              {t`Select a workflow to start`}
            </p>
            <p className='max-w-sm text-13 text-gray-10'>
              {t`Pick the request type from the dropdown above. Its form opens next.`}
            </p>
          </div>
        </AnimateSlideUp>
      )}
    </div>
  )
}
