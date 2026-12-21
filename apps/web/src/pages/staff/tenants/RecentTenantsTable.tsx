import { useLingui } from '@lingui/react/macro'
import { useDebouncedValue } from '@mantine/hooks'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { listTenantsForDeletion } from '@/api/v6/staff'
import Alert from '@/components/base/Alert'
import Badge from '@/components/base/Badge'
import Icon from '@/components/base/icon/Icon'
import InputText from '@/components/base/inputs/InputText'
import { DEFAULT_PAGE_SIZE } from '@/components/base/pagination/constants'
import Pagination from '@/components/base/pagination/Pagination'
import cn from '@/utils/cn'
import { formatDate } from '../license/helpers'

interface Props {
  /** Opens the delete preview for this owner email. */
  onPick: (email: string) => void
}

/**
 * Staff console → Delete tenants: every tenant, newest first, 10 a page, with a search on name, owner email or id.
 * Clicking a row opens the preview for its owner email. Protected tenants and tenants without an owner can't be picked.
 */
const RecentTenantsTable = ({ onPick }: Props) => {
  const { t } = useLingui()
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE)
  const [debounced] = useDebouncedValue(search.trim(), 300)

  const list = useQuery({
    placeholderData: keepPreviousData,
    queryKey: ['staff', 'tenant-deletion-list', debounced, page, pageSize],
    retry: false,
    queryFn: () =>
      listTenantsForDeletion({ page, pageSize, search: debounced }),
  })
  const items = list.data?.items ?? []
  const total = list.data?.total ?? 0

  return (
    <div className='space-y-3'>
      <div className='flex flex-wrap items-end justify-between gap-2'>
        <div className='text-12 font-medium text-gray-10'>
          {t`Recent tenants`}
        </div>
        <div className='w-full sm:w-80'>
          <InputText
            leftSection={<Icon className='text-gray-9' name='lucide:search' />}
            loading={list.isFetching && search.trim() !== ''}
            placeholder={t`Search name, owner email or tenant id`}
            value={search}
            clearable
            onChange={(v) => {
              setSearch(v)
              setPage(1)
            }}
          />
        </div>
      </div>

      {list.error && (
        <Alert text={t`The tenant list could not be read.`} variant='red' />
      )}

      <div className='overflow-x-auto rounded-lg border border-gray-4'>
        <table className='w-full text-left text-13'>
          <thead className='bg-gray-2 text-12 text-gray-10'>
            <tr>
              <th className='px-3 py-2 font-medium'>{t`Tenant`}</th>
              <th className='px-3 py-2 font-medium'>{t`Owner`}</th>
              <th className='px-3 py-2 font-medium'>{t`Type`}</th>
              <th className='px-3 py-2 font-medium'>{t`Created`}</th>
              <th className='px-3 py-2 text-right font-medium'>{t`Users`}</th>
            </tr>
          </thead>
          <tbody>
            {list.isLoading && (
              <tr>
                <td className='px-3 py-6 text-center text-gray-10' colSpan={5}>
                  {t`Loading…`}
                </td>
              </tr>
            )}
            {!list.isLoading && items.length === 0 && (
              <tr>
                <td className='px-3 py-6 text-center text-gray-10' colSpan={5}>
                  {debounced
                    ? t`No tenant matches this search.`
                    : t`No tenants.`}
                </td>
              </tr>
            )}
            {items.map((row) => {
              const pickable = !row.protected && !!row.owner
              return (
                <tr
                  key={row.id}
                  className={cn(
                    'border-t border-gray-3 align-top',
                    pickable
                      ? 'cursor-pointer hover:bg-gray-2'
                      : 'text-gray-10',
                  )}
                  title={
                    pickable
                      ? t`Show what deleting this owner's tenants removes`
                      : undefined
                  }
                  onClick={() => pickable && onPick(row.owner!)}
                >
                  <td className='px-3 py-2'>
                    <div className='font-medium text-gray-13'>{row.name}</div>
                    <div className='text-11 text-gray-10'>{row.id}</div>
                  </td>
                  <td className='px-3 py-2 break-all'>
                    {row.owner ?? '-'}
                    {row.protected && (
                      <div className='mt-1'>
                        <Badge color='gray' label={t`Protected`} />
                      </div>
                    )}
                  </td>
                  <td className='px-3 py-2'>
                    <Badge
                      color={row.environment === 'sandbox' ? 'gold' : 'blue'}
                      label={
                        row.environment === 'sandbox' ? t`Sandbox` : t`App`
                      }
                    />
                  </td>
                  <td className='px-3 py-2 whitespace-nowrap'>
                    {formatDate(row.createdAtUtc)}
                  </td>
                  <td className='px-3 py-2 text-right'>{row.users}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      {total > 0 && (
        <Pagination
          itemLabel={t`Tenants`}
          page={page}
          pageSize={pageSize}
          totalItems={total}
          onPageChange={setPage}
          onPageSizeChange={setPageSize}
        />
      )}
    </div>
  )
}

RecentTenantsTable.displayName = 'RecentTenantsTable'
export default RecentTenantsTable
