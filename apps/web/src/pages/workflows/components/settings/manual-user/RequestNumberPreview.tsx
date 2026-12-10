import { useLingui } from '@lingui/react/macro'
import Button from '@/components/base/button/Button'
import useWorkflowStore from '../../../stores/useWorkflowStore'
import { getFormatPreview } from '../../../utils/prefixFormat'
import PanelCard from '../../panel-shell/PanelCard'

/**
 * The design's "Request number" card on the Start step. Request numbers are a
 * workflow setting, so this shows the workflow's real format and opens
 * Workflow settings on its Request number tab to change it.
 */
export default function RequestNumberPreview() {
  const { t } = useLingui()
  const prefixSegments = useWorkflowStore((s) => s.prefixSegments)
  const openSettings = useWorkflowStore((s) => s.openSettings)
  const format = getFormatPreview(prefixSegments)
  return (
    <PanelCard
      description={t`Every request of this workflow is numbered this way.`}
      icon='lucide:hash'
      title={t`Request number`}
      action={
        <Button
          color='gray'
          size='sm'
          variant='outline'
          onClick={() => openSettings('number')}
        >
          {t`Change`}
        </Button>
      }
    >
      <div className='rounded-lg bg-gray-2 px-3 py-2 text-12 text-gray-11'>
        <span className='font-semibold'>{t`Looks like:`}</span>{' '}
        <span className='font-medium text-primary-11'>
          {format || t`Not set yet`}
        </span>
      </div>
    </PanelCard>
  )
}
