import type { KeyboardEvent } from 'react'
import { useLingui } from '@lingui/react/macro'
import InputSegmentedControl from '@/components/base/inputs/InputSegmentedControl'

export type ModuleTabId = 'mine' | 'templates'

interface Props {
  /** "My Workflows", with the count when known. */
  mineLabel: string
  value: ModuleTabId
  className?: string
  mineCount?: number
  templatesCount?: number
  onChange: (value: ModuleTabId) => void
}

/** `My <Module> (count) | Templates (count)`. Arrow keys switch tab. */
const ModuleTabs = ({
  className,
  mineCount,
  mineLabel,
  templatesCount,
  value,
  onChange,
}: Props) => {
  const { t } = useLingui()
  const options = [
    {
      id: 'mine',
      name: mineCount == null ? mineLabel : `${mineLabel} (${mineCount})`,
    },
    {
      id: 'templates',
      name:
        templatesCount == null
          ? t`Templates`
          : t`Templates (${templatesCount})`,
    },
  ]
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault()
      onChange(value === 'mine' ? 'templates' : 'mine')
    }
  }
  return (
    <div className={className} onKeyDown={onKeyDown}>
      <InputSegmentedControl
        options={options}
        value={options.find((o) => o.id === value) ?? options[0]}
        onChange={(o) => onChange(o.id as ModuleTabId)}
      />
    </div>
  )
}

export default ModuleTabs
