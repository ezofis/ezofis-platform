import { useLingui } from '@lingui/react/macro'
import EmptyState from '@/components/base/EmptyState'

/** Stand-in for a tab that a later slice builds (Try it, Evaluation, Use it). */
export default function TabPlaceholder() {
  const { t } = useLingui()
  return (
    <div
      className='flex justify-center py-10'
      data-testid='agent-tab-placeholder'
    >
      <EmptyState
        description={t`This part of the agent page is coming soon.`}
        icon='lucide:hammer'
        title={t`Coming soon`}
      />
    </div>
  )
}
