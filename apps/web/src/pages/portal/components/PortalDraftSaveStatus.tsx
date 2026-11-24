import { useLingui } from '@lingui/react/macro'
import Icon from '@/components/base/icon/Icon'
import cn from '@/utils/cn'
import type { DraftSaveStatus } from '../hooks/usePortalDraftAutoSave'

// One quiet line above the form: Saving draft… / Draft saved / Couldn't save
const PortalDraftSaveStatus = ({ status }: { status: DraftSaveStatus }) => {
  const { t } = useLingui()
  if (status === 'idle') return null

  const view = {
    error: {
      className: 'text-red-11',
      icon: 'lucide:cloud-off',
      text: t`Couldn't save your draft. Retrying…`,
    },
    saved: {
      className: 'text-green-11',
      icon: 'lucide:cloud-check',
      text: t`Draft saved`,
    },
    saving: {
      className: 'text-gray-10',
      icon: 'lucide:loader-circle',
      text: t`Saving draft…`,
    },
  }[status]

  return (
    <div
      aria-live='polite'
      className={cn(
        'flex items-center justify-end gap-1.5 text-12 transition-colors',
        view.className,
      )}
    >
      <Icon
        className={cn('size-3.5', status === 'saving' && 'animate-spin')}
        name={view.icon}
      />
      <span>{view.text}</span>
    </div>
  )
}

export default PortalDraftSaveStatus
