import { useLingui } from '@lingui/react/macro'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { listDeletedDataTables, restoreDataTable } from '@/api/v6/dataTables'
import Button from '@/components/base/button/Button'
import Drawer from '@/components/base/Drawer'
import showToast from '@/components/base/toast/showToast'
import { formatDatetime } from '@/utils/dayjs'
import { DATA_TABLES_KEY } from './tableHelpers'

const DELETED_KEY = [...DATA_TABLES_KEY, 'deleted'] as const

/** Deleted tables, with their rows, that a person can bring back. */
export default function DeletedTables({
  opened,
  onClose,
}: {
  opened: boolean
  onClose: () => void
}) {
  const { t } = useLingui()
  const client = useQueryClient()
  const query = useQuery({
    enabled: opened,
    queryFn: listDeletedDataTables,
    queryKey: DELETED_KEY,
  })
  const restore = useMutation({
    mutationFn: (id: string) => restoreDataTable(id),
    onError: (error) =>
      showToast({
        message:
          error instanceof Error
            ? error.message
            : t`Could not bring the table back.`,
        variant: 'error',
      }),
    onSuccess: () => {
      showToast({ message: t`Table brought back`, variant: 'success' })
      void client.invalidateQueries({ queryKey: DATA_TABLES_KEY })
    },
  })
  const items = query.data ?? []

  return (
    <Drawer opened={opened} width={480} onClose={onClose}>
      <div className='flex h-full flex-col'>
        <div className='border-border flex items-center justify-between border-b px-4 py-3'>
          <h2 className='text-15 font-semibold'>{t`Recently deleted`}</h2>
          <Button
            label={t`Close`}
            size='sm'
            variant='outline'
            onClick={onClose}
          />
        </div>
        <div className='flex-1 overflow-y-auto px-4 py-3'>
          {query.isError ? (
            <p className='text-13'>{t`Could not load the deleted tables.`}</p>
          ) : items.length === 0 && !query.isLoading ? (
            <p className='text-13'>{t`No deleted tables.`}</p>
          ) : (
            <ul className='flex flex-col gap-3'>
              {items.map((item) => (
                <li
                  className='border-border flex items-center justify-between gap-3 rounded-md border p-3 text-13'
                  key={item.id}
                >
                  <div className='min-w-0'>
                    <div className='truncate font-medium'>{item.name}</div>
                    <div>
                      {formatDatetime(item.deletedAtUtc, 'datetime')}
                      {item.deletedByName ? ` · ${item.deletedByName}` : ''}
                    </div>
                  </div>
                  <Button
                    disabled={restore.isPending}
                    label={t`Bring back`}
                    size='sm'
                    variant='outline'
                    onClick={() => restore.mutate(item.id)}
                  />
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </Drawer>
  )
}
