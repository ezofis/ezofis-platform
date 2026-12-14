import { useLingui } from '@lingui/react/macro'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import {
  type DataTableChange,
  type DataTableColumn,
  listDataTableChanges,
} from '@/api/v6/dataTables'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import Drawer from '@/components/base/Drawer'
import EmptyState from '@/components/base/EmptyState'
import Icon from '@/components/base/icon/Icon'
import cn from '@/utils/cn'
import { formatDatetime } from '@/utils/dayjs'
import { DATA_TABLES_KEY } from './tableHelpers'

const PAGE_SIZE = 25

const text = (value: unknown) =>
  value === null || value === undefined || value === ''
    ? '-'
    : typeof value === 'object'
      ? JSON.stringify(value)
      : String(value)

/** A value as the grid shows it: dates read the app's way. */
const shown = (column: DataTableColumn, value: unknown) => {
  if (text(value) === '-') return '-'
  if (column.type === 'DATE') return formatDatetime(String(value))
  if (column.type === 'DATETIME')
    return formatDatetime(String(value), 'datetime')
  return text(value)
}

const ACTION_STYLE: Record<
  DataTableChange['action'],
  { icon: string; tone: string }
> = {
  add: { icon: 'lucide:plus', tone: 'bg-green-3 text-green-11' },
  create: { icon: 'lucide:table-2', tone: 'bg-primary-3 text-primary-11' },
  delete: { icon: 'lucide:trash-2', tone: 'bg-red-3 text-red-11' },
  drop: { icon: 'lucide:trash-2', tone: 'bg-red-3 text-red-11' },
  import: { icon: 'lucide:upload', tone: 'bg-primary-3 text-primary-11' },
  rename: { icon: 'lucide:pencil', tone: 'bg-blue-3 text-blue-11' },
  restore: { icon: 'lucide:rotate-ccw', tone: 'bg-green-3 text-green-11' },
  sync: { icon: 'lucide:refresh-cw', tone: 'bg-primary-3 text-primary-11' },
  update: { icon: 'lucide:pencil', tone: 'bg-blue-3 text-blue-11' },
}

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
      .filter(
        (column) =>
          text(item.oldValues?.[column.key]) !==
          text(item.newValues?.[column.key]),
      )
      .map((column) => ({
        from: shown(column, item.oldValues?.[column.key]),
        label: column.label,
        to: shown(column, item.newValues?.[column.key]),
      }))

  return (
    <Drawer opened={opened} width={520} onClose={onClose}>
      <div className='flex h-full flex-col'>
        <div className='flex items-center gap-3 border-b border-gray-3 px-5 py-4'>
          <span className='flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary-3 text-primary-11'>
            <Icon className='size-4' name='lucide:history' />
          </span>
          <div className='mr-auto min-w-0'>
            <h2 className='text-15 font-semibold text-gray-13'>{t`History`}</h2>
            <p className='text-12 text-gray-10'>{t`Who changed what in this table`}</p>
          </div>
          <IconButton
            ariaLabel={t`Close`}
            color='gray'
            icon='lucide:x'
            size='sm'
            variant='ghost'
            onClick={onClose}
          />
        </div>
        <div className='min-h-0 flex-1 overflow-y-auto bg-gray-1 p-4'>
          {query.isError ? (
            <p className='text-13 text-red-11' role='alert'>
              {t`Could not load the history.`}
            </p>
          ) : items.length === 0 && !query.isLoading ? (
            <div className='flex justify-center px-4 py-10'>
              <EmptyState
                description={t`Changes made before the history was added are not shown.`}
                icon='lucide:history'
                title={t`No changes yet`}
              />
            </div>
          ) : (
            <ul className='flex flex-col gap-3'>
              {items.map((item) => {
                const changed = changes(item)
                return (
                  <li
                    className='flex gap-3 rounded-xl border border-gray-3 bg-surface p-3 text-13 shadow-xs'
                    key={item.id}
                  >
                    <span
                      className={cn(
                        'flex size-8 shrink-0 items-center justify-center rounded-full',
                        ACTION_STYLE[item.action]?.tone,
                      )}
                    >
                      <Icon
                        className='size-4'
                        name={
                          ACTION_STYLE[item.action]?.icon || 'lucide:history'
                        }
                      />
                    </span>
                    <div className='min-w-0 flex-1'>
                      <div className='flex flex-wrap justify-between gap-x-3'>
                        <span className='font-medium text-gray-13'>
                          {actionLabel[item.action]}
                        </span>
                        <span className='text-12 whitespace-nowrap text-gray-10'>
                          {formatDatetime(item.atUtc, 'datetime')}
                        </span>
                      </div>
                      <div className='text-12 text-gray-11'>
                        {item.changedBy}
                      </div>
                      {item.rowCount === null ? null : (
                        <RowCount count={item.rowCount} />
                      )}
                      {item.note ? (
                        <div className='text-gray-11'>{item.note}</div>
                      ) : null}
                      {changed.length ? (
                        <div className='mt-2 flex flex-col gap-1 rounded-lg bg-gray-2 px-2.5 py-2 break-words text-gray-12'>
                          {changed.map((c) => (
                            <div key={c.label}>
                              <span className='text-gray-10'>{c.label}: </span>
                              {item.action === 'add' ? (
                                c.to
                              ) : item.action === 'delete' ? (
                                c.from
                              ) : (
                                <>
                                  {c.from} → {c.to}
                                </>
                              )}
                            </div>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
        {lastPage > 1 ? (
          <div className='flex items-center justify-between border-t border-gray-3 px-4 py-3'>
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
