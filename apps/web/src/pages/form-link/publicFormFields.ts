import { type FormPanel, isFileField } from '@/pages/portal/helpers/portalForm'

/** Panels without file upload fields, for a shared form with no folder for files. */
export const withoutFileFields = (panels: FormPanel[]): FormPanel[] =>
  panels.map((panel) => ({
    ...panel,
    fields: panel.fields?.filter((field) => !isFileField(field)),
  }))

type TableSettings = {
  specific?: { tableColumns?: Array<Record<string, unknown>> }
}

/** Tables without their file columns: those upload as an EZOFIS user, which a visitor is not. */
export const withoutTableFileColumns = (panels: FormPanel[]): FormPanel[] =>
  panels.map((panel) => ({
    ...panel,
    fields: panel.fields?.map((field) => {
      const settings = field.settings as TableSettings | undefined
      const columns = settings?.specific?.tableColumns
      if (!Array.isArray(columns) || !columns.some(isFileField)) return field
      return {
        ...field,
        settings: {
          ...settings,
          specific: {
            ...settings?.specific,
            tableColumns: columns.filter((column) => !isFileField(column)),
          },
        },
      }
    }),
  }))
