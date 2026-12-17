import { useLingui } from '@lingui/react/macro'
import type { DataTableListItem } from '@/api/v6/dataTables'
import {
  isSyncedSource,
  SOURCE_META,
} from '@/pages/settings/components/tables/tableHelpers'

type Summarised = Pick<
  DataTableListItem,
  'columnCount' | 'lastSyncedAtUtc' | 'rowCount' | 'sourceType'
>

/**
 * One line about a table of Settings, so a person can tell tables apart without opening them:
 * how many rows (and columns), where the rows come from and, for a synced table, when it last synced.
 */
export default function useDataTableSummary() {
  const { i18n, t } = useLingui()
  return (
    table: Summarised,
    options: { columns?: boolean; part?: 'count' | 'detail' } = {},
  ) => {
    const rows = table.rowCount
    const columns = table.columnCount
    const parts = [rows === 1 ? t`1 row` : t`${rows} rows`]
    if (options.columns)
      parts.push(columns === 1 ? t`1 column` : t`${columns} columns`)
    const source = SOURCE_META[table.sourceType]
    if (source) parts.push(i18n._(source.label))
    if (isSyncedSource(table.sourceType)) {
      const when = table.lastSyncedAtUtc
        ? new Date(table.lastSyncedAtUtc).toLocaleDateString()
        : ''
      parts.push(when ? t`synced ${when}` : t`not synced yet`)
    }
    // `count` is the row count alone (it sits at the right of a list row); `detail` is the rest (it sits by the name).
    if (options.part === 'count') return parts[0]
    if (options.part === 'detail') return parts.slice(1).join(' · ')
    return parts.join(' · ')
  }
}
