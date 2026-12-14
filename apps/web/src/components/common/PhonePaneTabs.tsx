import { useLingui } from '@lingui/react/macro'
import cn from '@/utils/cn'

export type PhonePane = 'details' | 'document'

type Props = {
  value: PhonePane
  onChange: (pane: PhonePane) => void
}

/** Phone only: a document and its details do not fit side by side, so one is shown at a time. */
export default function PhonePaneTabs({ value, onChange }: Props) {
  const { t } = useLingui()
  const panes: { id: PhonePane; label: string }[] = [
    { id: 'details', label: t`Details` },
    { id: 'document', label: t`Document` },
  ]

  return (
    <div
      className='flex shrink-0 gap-1 border-b border-gray-3 bg-surface p-1.5 md:hidden'
      role='tablist'
    >
      {panes.map((pane) => (
        <button
          aria-selected={value === pane.id}
          key={pane.id}
          role='tab'
          type='button'
          className={cn(
            'flex-1 rounded-md py-1.5 text-13 font-medium transition-colors active:scale-95',
            value === pane.id
              ? 'bg-primary-3 text-primary-11'
              : 'text-gray-11 hover:bg-gray-2',
          )}
          onClick={() => onChange(pane.id)}
        >
          {pane.label}
        </button>
      ))}
    </div>
  )
}
