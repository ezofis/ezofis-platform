/** Moves a Lookup of one agent into Settings > Tables, where it can be shared and kept up to date. */
import type { TableModel } from './agentData'
import {
  createDataTable,
  type DataTableColumnType,
  deleteDataTable,
  importUploadedFile,
} from './dataTables'

const TYPES: Record<string, DataTableColumnType> = {
  money: 'CURRENCY',
  number: 'NUMBER',
  text: 'TEXT',
  yes_no: 'BOOLEAN',
}

const cell = (value: unknown) => `"${String(value ?? '').replace(/"/g, '""')}"`

/** The rows as a CSV file, with the column names first. */
export const lookupCsv = (table: Pick<TableModel, 'columns' | 'rows'>) =>
  [
    table.columns.map((c) => cell(c.name)).join(','),
    ...table.rows.map((row) =>
      table.columns.map((c) => cell(row[c.name])).join(','),
    ),
  ].join('\r\n')

/**
 * Creates the table with the Lookup's saved columns and rows, then links it.
 * If anything fails the new table is removed again, so nothing is left behind.
 */
export async function copyLookupToDynamic(
  title: string,
  lookup: Pick<TableModel, 'columns' | 'rows'>,
  link: (table: { id: string; name: string }) => Promise<void>,
) {
  const created = await createDataTable({
    access: [],
    columns: lookup.columns.map((c) => ({
      key: c.name,
      label: c.name,
      required: false,
      type: TYPES[c.type] ?? 'TEXT',
    })),
    description: '',
    name: title,
    source: {
      connectorId: null,
      entity: null,
      filePath: null,
      sheetName: null,
      syncIntervalMinutes: 0,
      type: 'MANUAL',
    },
  })
  try {
    if (lookup.rows.length) {
      const result = await importUploadedFile(
        created.id,
        {
          file: new File([lookupCsv(lookup)], 'lookup.csv', {
            type: 'text/csv',
          }),
          mapping: lookup.columns.map((c) => ({
            columnKey: c.name,
            sourceField: c.name,
          })),
          mode: 'REPLACE',
        },
        // Asking for progress makes a slow import wait for its end: the caller
        // removes the Lookup next, so every row has to be there.
        () => undefined,
      )
      if (result.running)
        throw new Error('The rows are still being copied. Please try again.')
    }
    await link({ id: created.id, name: title })
  } catch (error) {
    await deleteDataTable(created.id).catch(() => undefined)
    throw error
  }
}
