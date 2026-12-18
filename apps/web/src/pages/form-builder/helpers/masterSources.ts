import { t } from '@lingui/core/macro'
import {
  sourceTableId,
  tableSource,
} from '@/pages/workflows/utils/agentMasters'

export interface MasterSource {
  id: string
  name: string
  description?: string
}

/**
 * All a field can read: the tables of Settings > Tables, then the master forms. A table is saved as `table:<id>` where a form's id would be.
 *
 * `saved` is the source the field already uses. A table the person has no
 * rights on is missing from `tables`, so it is added to keep it visible.
 */
export const masterSourceOptions = (
  forms: MasterSource[],
  tables: { id: string; name: string }[],
  saved?: { id: string; name?: string },
): MasterSource[] => {
  const options = [
    ...tables.map((table) => ({
      description: t`Table`,
      id: tableSource(table.id),
      name: table.name,
    })),
    ...forms,
  ]
  if (
    saved &&
    sourceTableId(saved.id) &&
    !options.some((option) => option.id === saved.id)
  ) {
    options.push({
      description: t`Table`,
      id: saved.id,
      name: saved.name || t`A table you can't open`,
    })
  }
  return options
}

/**
 * What a picker offers: the tables, and the master form the setting already
 * uses. Other master forms are no longer offered; they keep working where used.
 */
export const pickableSources = <T extends { id: string }>(
  sources: T[],
  savedId: unknown,
): T[] =>
  sources.filter(
    (source) =>
      sourceTableId(source.id) || String(source.id) === String(savedId ?? ''),
  )

/** Only the master forms, for settings that cannot read a table. */
export const masterFormsOnly = <T extends { id: string }>(sources: T[]): T[] =>
  sources.filter((source) => !sourceTableId(source.id))
