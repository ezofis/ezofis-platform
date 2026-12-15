import type { ReactNode } from 'react'
import { useLingui } from '@lingui/react/macro'
import Menu from '@/components/base/menu/Menu'
import MenuItem from '@/components/base/menu/MenuItem'
import AiBrandIcon from '@/components/common/AiBrandIcon'

/** A "New" button that first asks which builder to use. */
export default function NewBuilderMenu({
  target,
  onAi,
  onManual,
}: {
  target: ReactNode
  onAi: () => void
  onManual: () => void
}) {
  const { t } = useLingui()

  return (
    <Menu position='bottom-end' target={target} width={200} withinPortal>
      <MenuItem
        icon='lucide:wrench'
        label={t`Manual builder`}
        onClick={onManual}
      />
      <MenuItem
        label={t`AI builder`}
        leftSection={
          <AiBrandIcon className='size-4' variant='outline-purple' />
        }
        onClick={onAi}
      />
    </Menu>
  )
}
