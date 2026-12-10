import { queryOptions } from '@tanstack/react-query'
import type { Question } from '@/pages/form-builder/store/formStore'
import formApi from '@/api/form/form'
import { getFormFieldsQueryOptions } from '@/api/form/queries'
import {
  type DataTableRow,
  getDataTable,
  listDataTableRows,
  listDataTables,
} from '@/api/v6/dataTables'
import { entryList, type EntryRow } from './slaCustomSetup'

/**
 * Custom Setup reads its rules from an SLA form's entries or an SLA table's
 * rows (Settings > Tables). A table is saved as "table:{id}" where a form's id
 * would be, and is given the form's shape here, so the screens treat both the
 * same. The API does likewise (SlaDataTable).
 */
const TABLE_PREFIX = 'table:'

const tableId = (slaMasterId: null | string | undefined) =>
  slaMasterId?.startsWith(TABLE_PREFIX)
    ? slaMasterId.slice(TABLE_PREFIX.length)
    : null

/** SLA tables the user can see, ready for the rule picker. */
export const slaTablesQueryOptions = () =>
  queryOptions({
    queryKey: ['data-tables', 'sla'] as const,
    queryFn: async () =>
      (await listDataTables())
        .filter((table) => table.sourceType === 'SLA')
        .map((table) => ({
          id: `${TABLE_PREFIX}${table.id}`,
          name: table.name,
        })),
  })

/** The rule source's fields: the form's, or the table's columns. */
export const slaFieldsQueryOptions = (slaMasterId: null | string) => {
  const table = tableId(slaMasterId)
  const form = getFormFieldsQueryOptions(table ? '' : String(slaMasterId ?? ''))
  if (!table) return form
  return {
    ...form,
    enabled: true,
    queryKey: ['data-tables', table, 'sla-fields'],
    queryFn: async () =>
      (await getDataTable(table)).columns.map((column) => ({
        id: column.key,
        label: column.label,
        type: column.type,
        settings: {
          specific: {
            tableColumns: (column.columns ?? []).map((inner) => ({
              id: inner.key,
              label: inner.label,
            })),
          },
        },
      })) as unknown as Question[],
  } as unknown as typeof form
}

const PAGE_SIZE = 500

const loadRows = async (table: string): Promise<EntryRow[]> => {
  const rows: DataTableRow[] = []
  for (let page = 1; ; page += 1) {
    const result = await listDataTableRows(table, { page, pageSize: PAGE_SIZE })
    rows.push(...result.items)
    if (!result.items.length || rows.length >= result.total) break
  }
  return rows.map((row) => ({ ...row.values, item_id: row.id }))
}

/** The rules: the form's entries, or the table's rows. */
export const slaEntriesQueryOptions = (slaMasterId: null | string) => {
  const table = tableId(slaMasterId)
  return queryOptions({
    enabled: Boolean(slaMasterId),
    queryKey: table
      ? ['data-tables', table, 'sla-entries']
      : ['sla-master-entries', slaMasterId],
    queryFn: async () => {
      if (table) return loadRows(table)
      const response = await formApi.getFormEntries(
        String(slaMasterId),
        1,
        1000,
      )
      return entryList(response?.data)
    },
  })
}
