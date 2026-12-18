import { useLingui } from '@lingui/react/macro'
import { useNavigate } from '@tanstack/react-router'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'

/** Shown in place of PO Setup when the workflow keeps its PO master in a table: the rows are imported on the Tables page. */
export default function PoMasterInTable({ onClose }: { onClose: () => void }) {
  const { t } = useLingui()
  const navigate = useNavigate()

  return (
    <div
      className='flex h-full w-full flex-1 flex-col items-center justify-center gap-4 bg-surface-muted p-6 text-center'
      data-testid='po-master-in-table'
    >
      <div className='flex size-10 items-center justify-center rounded-lg bg-accent-soft'>
        <Icon className='size-5 text-primary-9' name='lucide:table-2' />
      </div>
      <div className='max-w-md space-y-1.5'>
        <h1 className='text-16 font-semibold text-gray-13'>
          {t`Purchase orders are kept in a table`}
        </h1>
        <p className='text-13 text-gray-11'>
          {t`This workflow reads its purchase orders from Tables. Open the table there to add or import them.`}
        </p>
      </div>
      <div className='flex gap-2'>
        <Button
          color='gray'
          label={t`Close`}
          variant='ghost'
          onClick={onClose}
        />
        <Button
          label={t`Open Tables`}
          onClick={() => {
            onClose()
            void navigate({ to: '/tables' })
          }}
        />
      </div>
    </div>
  )
}
