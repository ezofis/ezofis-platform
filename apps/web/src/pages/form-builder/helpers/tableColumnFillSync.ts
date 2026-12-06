// "Fill Value" for SHORT_TEXT / NUMBER / DATE / DATE_TIME / TIME table columns: a column can take
// its value from another column of the same row, or from a master-table row
// matched on another column's value. Stored on the column as
// specific.defaultValueType = 'ASSIGN_PARENT_FIELD' | 'MASTER' with
// specific.parentFieldId (the source column id) and, for MASTER,
// specific.masterFormId / masterFormColumn.

export const FILL_SYNC_COLUMN_TYPES = [
  'SHORT_TEXT',
  'NUMBER',
  'DATE',
  'DATE_TIME',
  'TIME',
]

type AnyColumn = {
  id: string
  settings?: { specific?: Record<string, any> }
  type?: string
}

const specificOf = (col: AnyColumn) => col?.settings?.specific || {}

/**
 * Ids of the columns whose options are filtered by `sourceColId` ("cascade
 * from column"), including columns filtered by those in turn. Their saved
 * selections no longer match once the source value changes.
 */
export function getCascadeDependents(
  columns: Array<{
    id: string
    settings?: { lookupSettings?: { cascadeFromColumn?: string } }
  }>,
  sourceColId: string,
): string[] {
  const found: string[] = []
  const queue = [sourceColId]
  while (queue.length > 0) {
    const parentId = queue.shift()
    for (const c of columns) {
      if (
        c.id !== sourceColId &&
        !found.includes(c.id) &&
        String(c.settings?.lookupSettings?.cascadeFromColumn || '') === parentId
      ) {
        found.push(c.id)
        queue.push(c.id)
      }
    }
  }
  return found
}

/** Columns that mirror `sourceColId`'s cell value. */
export function getCopyTargets<T extends AnyColumn>(
  columns: T[],
  sourceColId: string,
): T[] {
  return columns.filter(
    (c) =>
      c.id !== sourceColId &&
      specificOf(c).defaultValueType === 'ASSIGN_PARENT_FIELD' &&
      String(specificOf(c).parentFieldId || '') === sourceColId,
  )
}

/**
 * The master-form column to match `sourceCol`'s value against: the master
 * column that column itself lists (V5 behaviour), else its own header.
 */
export function getMasterMatchColumn(sourceCol: AnyColumn & { name?: string }) {
  return String(specificOf(sourceCol).masterFormColumn || sourceCol.name || '')
}

/** Columns filled from a master table row matched on `sourceColId`. */
export function getMasterTargets<T extends AnyColumn>(
  columns: T[],
  sourceColId: string,
): T[] {
  return columns.filter((c) => {
    const s = specificOf(c)
    return (
      c.id !== sourceColId &&
      s.defaultValueType === 'MASTER' &&
      Boolean(s.masterFormId) &&
      Boolean(s.masterFormColumn) &&
      String(s.parentFieldId || '') === sourceColId
    )
  })
}
