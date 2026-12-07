import type {
  ChatFieldType,
  ChatFormColumn,
  ChatFormField,
} from '@/api/v6/agentTry'
import {
  collectFormPanels,
  type FormControl,
  getQuestionOptions,
  isFieldMandatory,
  normalizeFormPanels,
} from '@/pages/portal/helpers/portalForm'
import {
  isFieldHidden,
  isFieldReadOnly,
} from '@/pages/requests/components/workflow-request/utils/fieldRendering'

// Types not listed (files, signature, calculated, layout...) are not filled by chat.
const TYPES: Record<string, ChatFieldType> = {
  CURRENCY_AMOUNT: 'number',
  DATE: 'date',
  DATE_TIME: 'date_time',
  DYNAMIC_TABLE: 'table',
  EMAIL: 'text',
  FULL_NAME: 'text',
  LONG_TEXT: 'long_text',
  MULTI_SELECT: 'multi_choice',
  MULTIPLE_CHOICE: 'multi_choice',
  NUMBER: 'number',
  PHONE_NUMBER: 'text',
  SHORT_TEXT: 'text',
  SINGLE_CHOICE: 'choice',
  SINGLE_SELECT: 'choice',
  TABLE: 'table',
  TIME: 'time',
  URL: 'text',
  YES_NO_TOGGLE: 'boolean',
}

const column = (field: FormControl): ChatFormColumn | null => {
  const type = TYPES[String(field.type || '').toUpperCase()]
  const id = String(field.id || field.jsonId || '')
  if (!type || !id || isFieldHidden(field) || isFieldReadOnly(field))
    return null
  const options = getQuestionOptions(field).map((o) => o.name)
  return {
    id,
    label: String(field.label || field.name || id),
    options: options.length ? options : undefined,
    required: isFieldMandatory(field),
    type,
  }
}

const tableColumns = (field: FormControl): ChatFormColumn[] => {
  const settings = field.settings as
    { specific?: { tableColumns?: FormControl[] } } | undefined
  return (settings?.specific?.tableColumns ?? [])
    .map(column)
    .filter((c): c is ChatFormColumn => Boolean(c && c.type !== 'table'))
}

/** The saved form as the chat agent reads it. */
export const toChatForm = (formJson: unknown): ChatFormField[] =>
  normalizeFormPanels(collectFormPanels(formJson))
    .flatMap((panel) => panel.fields ?? [])
    .flatMap((field): ChatFormField[] => {
      const base = column(field)
      if (!base) return []
      if (base.type !== 'table') return [base]
      const columns = tableColumns(field)
      return columns.length ? [{ ...base, columns }] : []
    })
