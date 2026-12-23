import { useQuery } from '@tanstack/react-query'
import { listDataTables } from '@/api/v6/dataTables'
import { DATA_TABLES_KEY } from './tableHelpers'

/** Whether one of these tables already has the name. Case and outer spaces do not make it different. */
export const isNameTaken = (
  tables: { id: string; name: string }[],
  name: string,
  exceptId?: string,
) => {
  const wanted = name.trim().toLowerCase()
  return (
    Boolean(wanted) &&
    tables.some(
      (t) => t.id !== exceptId && t.name.trim().toLowerCase() === wanted,
    )
  )
}

/** The active tables, to check a new name against. Deleted tables do not hold their names. */
export const useActiveTables = (enabled = true) =>
  useQuery({
    enabled,
    queryFn: listDataTables,
    queryKey: DATA_TABLES_KEY,
    staleTime: 0,
  }).data ?? []
