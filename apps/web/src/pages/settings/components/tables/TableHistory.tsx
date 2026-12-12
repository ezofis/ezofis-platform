import { useLingui } from '@lingui/react/macro'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import {
  type DataTableChange,
  type DataTableColumn,
  listDataTableChanges,
} from '@/api/v6/dataTables'
import Button from '@/components/base/button/Button'
import Drawer from '@/components/base/Drawer'
import { formatDatetime } from '@/utils/dayjs'
import { DATA_TABLES_KEY } from './tableHelpers'

const PAGE_SIZE = 25

const text = (value: unknown) =>
  value === null || value === undefined || value === ''
    ? '-'
    : typeof value === 'object'
      ? JSON.stringify(value)
      : String(value)

/** The table's change log: who changed what, how (app, MCP or an agent), and the old and new values. */
export default function TableHistory({
  columns,
  opened,
  tableId,
  onClose,
}: {
  columns: DataTableColumn[]
  opened: boolean
  tableId: string
  onClose: () => void
}) {
  const { t } = useLingui()
  const [page, setPage] = useState(1)
  const query = useQuery({
    enabled: opened,
    placeholderData: keepPreviousData,
    queryKey: [...DATA_TABLES_KEY, tableId, 'changes', page],
    queryFn: () => listDataTableChanges(tableId, { page, pageSize: PAGE_SIZE }),
  })
  const items = query.data?.items ?? []
  const lastPage = Math.max(1, Math.ceil((query.data?.total ?? 0) / PAGE_SIZE))

  const actionLabel: Record<DataTableChange['action'], string> = {
    add: t`Added a row`,
    create: t`Created the table`,
    delete: t`Deleted a row`,
    drop: t`Deleted the table`,
    import: t`Imported rows`,
    rename: t`Changed the name or description`,
    restore: t`Brought the table back`,
    sync: t`Synced rows`,
    update: t`Changed a row`,
  }

  // Only the columns whose value changed (or all for an added or deleted row).
  const changes = (item: DataTableChange) =>
    columns
      .map((column) => ({
        from: item.oldValues?.[column.key],
        label: column.label,
        to: item.newValues?.[column.key],
      }))
      .filter((c) => text(c.from) !== text(c.to))

  return (
    <Drawer opened={opened} width={520} onClose={onClose}>
      <div className='flex h-full flex-col'>
        <div className='border-border flex items-center justify-between border-b px-4 py-3'>
          <h2 className='text-15 font-semibold'>{t`History`}</h2>
          <Button
            label={t`Close`}
            size='sm'
            variant='outline'
            onClick={onClose}
          />
        </div>
        <div className='flex-1 overflow-y-auto px-4 py-3'>
          {query.isError ? (
            <p className='text-13'>{t`Could not load the history.`}</p>
          ) : items.length === 0 && !query.isLoading ? (
            <p className='text-13'>
              {t`No changes yet. Changes made before the history was added are not shown.`}
            </p>
          ) : (
            <ul className='flex flex-col gap-3'>
              {items.map((item) => (
                <li
                  className='border-border rounded-md border p-3 text-13'
                  key={item.id}
                >
                  <div className='flex justify-between gap-3'>
                    <span className='font-medium'>
                      {actionLabel[item.action]}
                    </span>
                    <span className='whitespace-nowrap'>
                      {formatDatetime(item.atUtc, 'datetime')}
                    </span>
                  </div>
                  <div>{item.changedBy}</div>
                  {item.rowCount === null ? null : (
                    <RowCount count={item.rowCount} />
                  )}
                  {item.note ? <div>{item.note}</div> : null}
                  {changes(item).map((c) => (
                    <div className='mt-1' key={c.label}>
                      <span className='font-medium'>{c.label}: </span>
                      {item.action === 'add' ? (
                        text(c.to)
                      ) : item.action === 'delete' ? (
                        text(c.from)
                      ) : (
                        <>
                          {text(c.from)} → {text(c.to)}
                        </>
                      )}
                    </div>
                  ))}
                </li>
              ))}
            </ul>
          )}
        </div>
        {lastPage > 1 ? (
          <div className='border-border flex items-center justify-between border-t px-4 py-3'>
            <Button
              disabled={page <= 1}
              label={t`Newer`}
              size='sm'
              variant='outline'
              onClick={() => setPage(page - 1)}
            />
            <span className='text-13'>
              {page} / {lastPage}
            </span>
            <Button
              disabled={page >= lastPage}
              label={t`Older`}
              size='sm'
              variant='outline'
              onClick={() => setPage(page + 1)}
            />
          </div>
        ) : null}
      </div>
    </Drawer>
  )
}

function RowCount({ count }: { count: number }) {
  const { t } = useLingui()
  return <div>{t`${count} rows`}</div>
}
