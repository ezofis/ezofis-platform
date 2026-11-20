import { Icon } from '@iconify/react'
import { useLingui } from '@lingui/react/macro'
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react'
import InputDate from '@/components/base/inputs/InputDate'
import InputNumber from '@/components/base/inputs/InputNumber'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputText from '@/components/base/inputs/InputText'
import InputTextarea from '@/components/base/inputs/InputTextarea'
import Popover from '@/components/base/Popover'
import AiBrandIcon from '@/components/common/AiBrandIcon'
import { mapExternalRowsToTableColumns } from '@/pages/requests/components/workflow-request/components/TableFieldRenderer'
import {
  getConfiguredFieldOptions,
  getFieldOptions,
} from '@/pages/requests/components/workflow-request/utils/fieldRendering'
import cn from '@/utils/cn'
import type { AgentBlock } from './AgentSummaryBoxes'
import {
  collectFormFields,
  collectFormTableFields,
} from './AgentEditableTables'
import AgentFlatTable, { normalizeAgentTableRows } from './AgentFlatTable'
import {
  canEditAgentFormField,
  canViewAgentFormField,
} from './agentFormFieldAccess'
import { editableValueClass, onEditableValueKeyDown } from './editableValue'
import {
  buildQualifierViewModel,
  confidenceToneClass,
  dedupeQualifierRows,
  getFieldHeading,
  getFieldId,
  type QualifierScalarEntry,
  type QualifierTableEntry,
  qualifyDecisionStyle,
} from './qualifierResultUtils'
import TruncatedExpandText from './TruncatedExpandText'

export { getQualifierValue } from './qualifierResultUtils'

const ensureOnDemandTable = (field: any) => {
  if (!field) return field
  return {
    ...field,
    settings: {
      ...(field.settings || {}),
      specific: {
        ...(field.settings?.specific || {}),
        rowsType: 'ON_DEMAND',
      },
    },
  }
}

const resolveTableValue = (
  formModel: Record<string, any>,
  field: any | null,
  agentRows: Record<string, any>[],
) => {
  if (field) {
    const id = getFieldId(field)
    const stored = formModel?.[id]
    if (Array.isArray(stored) && stored.length > 0) return stored
    const columns = field?.settings?.specific?.tableColumns || []
    if (columns.length > 0 && (agentRows?.length ?? 0) > 0) {
      return mapExternalRowsToTableColumns(agentRows, columns)
    }
  }
  return agentRows || []
}

const controlLabel = (field: any | null, fallback?: string) =>
  field ? getFieldHeading(field) : fallback

const isEmptyDisplay = (value: string) => {
  const trimmed = value.trim()
  return (
    !trimmed ||
    trimmed === '—' ||
    trimmed.toLowerCase() === 'unknown' ||
    trimmed.toLowerCase() === 'unknown project'
  )
}

const formatFieldDisplay = (value: string) => {
  if (!isEmptyDisplay(value)) return value
  return 'NA'
}

const compactName = (value: string) =>
  value.toLowerCase().replace(/[\s._-]+/g, '')

const isItemColumnName = (name: string) =>
  ['item', 'product', 'itemname', 'sku'].includes(compactName(name))

const isReasonColumnName = (name: string) =>
  compactName(name).includes('reason')

const isCategoryColumnName = (name: string) =>
  compactName(name).includes('category')

const CATEGORY_META = '_category'

const readColumnValue = (
  row: Record<string, any>,
  columns: Array<{ id: string; name?: string }>,
  match: (name: string) => boolean,
) => {
  const column = columns.find(
    (col) => match(String(col.name || '')) || match(String(col.id || '')),
  )
  if (column) {
    const value = row[column.id]
    if (value != null && String(value).trim() !== '') return value
  }
  for (const [key, value] of Object.entries(row)) {
    if (key.startsWith('_')) continue
    if (!match(key)) continue
    if (value != null && String(value).trim() !== '') return value
  }
  return ''
}

/** Keep only the excluded table's own columns so matched-item ids are not added as headers. */
const projectRowOntoColumns = (
  row: Record<string, any>,
  targetColumns: Array<{ id: string; name?: string }>,
  sourceColumns: Array<{ id: string; name?: string }>,
  rowIndex = 0,
) => {
  const categoryValue =
    readColumnValue(row, sourceColumns, isCategoryColumnName) ||
    readColumnValue(row, targetColumns, isCategoryColumnName) ||
    row[CATEGORY_META] ||
    ''
  const next: Record<string, any> = {
    // Index keeps ids unique when several rows are projected in one pass.
    // Date.now() alone collides and makes every excluded row share a React key.
    _rowId: row._rowId || `row-${rowIndex}`,
  }
  if (String(categoryValue).trim() !== '') next[CATEGORY_META] = categoryValue
  targetColumns.forEach((col) => {
    const name = String(col.name || '')
    if (isItemColumnName(name)) {
      next[col.id] =
        readColumnValue(row, sourceColumns, isItemColumnName) ||
        readColumnValue(row, targetColumns, isItemColumnName) ||
        ''
      return
    }
    if (isCategoryColumnName(name)) {
      next[col.id] = categoryValue
      return
    }
    if (isReasonColumnName(name)) {
      next[col.id] =
        readColumnValue(row, targetColumns, isReasonColumnName) || ''
      return
    }
    const sameName = (value: string) => compactName(value) === compactName(name)
    next[col.id] =
      readColumnValue(row, targetColumns, sameName) ||
      readColumnValue(row, sourceColumns, sameName) ||
      ''
  })
  return next
}

const qualifierTableKind = (label: string) => {
  const text = label.toLowerCase()
  if (text.includes('exclud')) return 'excluded'
  if (text.includes('hold item')) return 'hold'
  if (text.includes('match')) return 'matched'
  return 'other'
}

const isAiInsightEntry = (entry: { label: string; resultKey: string }) => {
  const normalized = (value: string) =>
    value.toLowerCase().replace(/[_\-\s]+/g, '')
  return (
    normalized(entry.label) === 'aiinsight' ||
    normalized(entry.resultKey) === 'aiinsight'
  )
}

/** Same priority as header AI Insights for generic qualify responses. */
const resolveAiInsightSummary = (
  result: Record<string, any> | null | undefined,
  longTextEntries: QualifierScalarEntry[],
) => {
  const insightEntry = longTextEntries.find(isAiInsightEntry)
  if (insightEntry) {
    const fromEntry = stringifyScalar(insightEntry.value).trim()
    if (fromEntry) return fromEntry
  }

  const preferredKeys = [
    'Ai Insight',
    'AI Insight',
    'aiInsight',
    'ai_insight',
    'Detailed Reasoning',
    'Reasoning',
    'Decision',
  ]
  for (const key of preferredKeys) {
    const value = result?.[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }

  if (result && typeof result === 'object') {
    for (const [key, value] of Object.entries(result)) {
      const normalized = key.toLowerCase().replace(/[_\-\s]+/g, '')
      if (
        (normalized === 'aiinsight' ||
          normalized === 'detailedreasoning' ||
          normalized === 'reasoning') &&
        typeof value === 'string' &&
        value.trim()
      ) {
        return value.trim()
      }
    }
  }

  return ''
}

const compactKey = (value: string) =>
  value.toLowerCase().replace(/[\s._-]+/g, '')

/** "Cited Reasons" / "cited_reasons" / "Reasons": the reasons the agent cites for its decision. */
const isCitedReasonsLabel = (label: string) => {
  const key = compactKey(label)
  return key === 'citedreasons' || key === 'citedreason' || key === 'reasons'
}

/** "Rules Applied" / "rule_ids": the rule ids the decision used. */
const isRulesAppliedEntry = (entry: { label: string; resultKey: string }) =>
  [entry.label, entry.resultKey].some((value) =>
    ['rulesapplied', 'ruleids', 'rules'].includes(compactKey(value)),
  )

const splitRules = (value: unknown) =>
  (Array.isArray(value) ? value.map(String) : String(value ?? '').split(','))
    .map((rule) => rule.trim())
    .filter(Boolean)

type CitedReason = { quote: string; rule: string; source: string; text: string }

/** A cited-reason row (the run adapter's Reason / Rule / Evidence / Source, or the agent's own text / rule_id / ref keys). */
const toCitedReason = (row: Record<string, unknown>): CitedReason => {
  const pick = (...keys: string[]) => {
    for (const key of keys) {
      const value = row?.[key]
      if (typeof value === 'string' && value.trim()) return value.trim()
    }
    return ''
  }
  const ref = (
    row?.ref && typeof row.ref === 'object' ? row.ref : null
  ) as null | { doc_id?: unknown; page?: unknown; quote?: unknown }
  const refSource = ref
    ? [
        String(ref.doc_id ?? '').trim(),
        typeof ref.page === 'number' ? `page ${ref.page}` : '',
      ]
        .filter(Boolean)
        .join(' · ')
    : ''
  return {
    quote: pick('Evidence', 'Quote', 'quote') || String(ref?.quote ?? ''),
    rule: pick('Rule', 'rule_id', 'Rule Id'),
    source: pick('Source', 'source') || refSource,
    text: pick('Reason', 'Text', 'text', 'reason'),
  }
}

const RuleChip = ({
  className,
  value,
}: {
  className?: string
  value: string
}) => (
  <span
    className={cn(
      'inline-flex rounded bg-gray-3 px-1.5 font-mono text-12 text-gray-12',
      className,
    )}
  >
    {value}
  </span>
)

const stringifyScalar = (value: unknown) => {
  if (value === null || value === undefined) return ''
  if (Array.isArray(value)) return value.map(String).join(', ')
  if (typeof value === 'object') return ''
  return String(value)
}

interface HoverEditProps {
  activeEditId: string | null
  canEdit: boolean
  children: ReactNode
  editor: ReactNode
  fieldId: string
  className?: string
  /** When set, shown above the editable value. */
  heading?: ReactNode
  inline?: boolean
  label?: string
  onActivate: (id: string | null) => void
}

const HoverEditShell = ({
  activeEditId,
  canEdit,
  children,
  className,
  editor,
  fieldId,
  heading,
  inline = false,
  onActivate,
}: HoverEditProps) => {
  const rootRef = useRef<HTMLSpanElement>(null)
  const isActive = canEdit && activeEditId === fieldId

  useEffect(() => {
    if (!isActive) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null
      if (!target) return
      if (rootRef.current?.contains(target)) return
      if (
        target.closest(
          '[data-combobox-dropdown], [data-dates-dropdown], .mantine-Popover-dropdown',
        )
      ) {
        return
      }
      onActivate(null)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onActivate(null)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [isActive, onActivate])

  const wrapLabel = (node: ReactNode) => (
    <span
      className={cn(
        inline
          ? 'inline-flex max-w-full min-w-0 items-baseline align-baseline'
          : 'flex w-full min-w-0 items-baseline',
        className,
      )}
    >
      {node}
    </span>
  )

  if (!canEdit) {
    if (heading) {
      return wrapLabel(
        <span className='flex w-full min-w-0 flex-col gap-1'>
          <span className='flex min-w-0 items-center justify-between gap-2'>
            {heading}
          </span>
          <span className='block min-w-0'>{children}</span>
        </span>,
      )
    }
    return wrapLabel(
      <span
        className={cn(
          'min-w-0 overflow-hidden',
          inline ? 'inline align-baseline' : 'block w-full',
        )}
      >
        {children}
      </span>,
    )
  }

  const activate = () => onActivate(fieldId)
  // The value itself is the edit target: a field outline on hover / focus.
  const editableValue = (
    <span
      aria-label='Edit'
      role='button'
      tabIndex={0}
      className={cn(
        'min-w-0 overflow-hidden',
        inline ? 'inline-block max-w-full align-baseline' : 'block w-full',
        editableValueClass,
      )}
      onClick={(event) => {
        event.preventDefault()
        event.stopPropagation()
        activate()
      }}
      onKeyDown={onEditableValueKeyDown(activate)}
    >
      {children}
    </span>
  )

  if (heading) {
    return wrapLabel(
      <span className='flex w-full min-w-0 flex-col gap-1' ref={rootRef}>
        <span className='flex min-w-0 items-center justify-between gap-2'>
          {heading}
        </span>
        {isActive ? editor : editableValue}
      </span>,
    )
  }

  return wrapLabel(
    <span
      ref={rootRef}
      className={cn(
        'min-w-0',
        inline
          ? 'inline-flex max-w-full items-baseline align-baseline'
          : 'block w-full',
      )}
    >
      {isActive ? editor : editableValue}
    </span>,
  )
}

const InlineCaretInput = ({
  value,
  onChange,
}: {
  value: string
  onChange: (next: string) => void
}) => {
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const input = inputRef.current
    if (!input) return
    input.focus()
    const end = input.value.length
    input.setSelectionRange(end, end)
  }, [])

  return (
    <input
      className='m-0 [field-sizing:content] max-w-full min-w-[1.5rem] border-0 bg-transparent p-0 text-left text-sm leading-5 font-normal text-gray-12 outline-none'
      ref={inputRef}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
  )
}

const ScalarEditor = ({
  compact = false,
  field,
  value,
  onChange,
}: {
  compact?: boolean
  field: any
  value: any
  onChange: (next: any) => void
}) => {
  const type = String(field?.type || 'SHORT_TEXT').toUpperCase()
  const inputClass = compact ? 'min-w-[10rem] text-sm' : 'w-full'
  const isPlainText =
    type === 'SHORT_TEXT' ||
    type === 'TEXT' ||
    type === 'NUMBER' ||
    type === 'CURRENCY_AMOUNT' ||
    type === 'COUNTER'
  if (compact && isPlainText) {
    return (
      <InlineCaretInput
        value={value != null ? String(value) : ''}
        onChange={onChange}
      />
    )
  }
  if (type === 'DATE') {
    return (
      <InputDate
        className={inputClass}
        value={value != null && value !== '' ? String(value) : null}
        onChange={(v) => onChange(v || '')}
      />
    )
  }
  if (type === 'NUMBER' || type === 'CURRENCY_AMOUNT' || type === 'COUNTER') {
    return (
      <InputNumber
        className={inputClass}
        value={value != null ? value : ''}
        onChange={(v) => onChange(v)}
      />
    )
  }
  if (
    type === 'SINGLE_SELECT' ||
    type === 'DROPDOWN' ||
    type === 'SINGLE_CHOICE'
  ) {
    const options =
      getConfiguredFieldOptions(field).length > 0
        ? getConfiguredFieldOptions(field)
        : getFieldOptions(field)
    const selected =
      value != null && value !== ''
        ? options.find((o) => String(o.id) === String(value)) || {
            id: String(value),
            name: String(value),
          }
        : null
    return (
      <InputSelect
        className={inputClass}
        options={options}
        value={selected}
        searchable
        onChange={(opt) => onChange(opt ? String(opt.id) : '')}
      />
    )
  }
  if (type === 'LONG_TEXT') {
    return (
      <InputTextarea
        className={inputClass}
        maxRows={compact ? 4 : 8}
        minRows={compact ? 1 : 2}
        value={value != null ? String(value) : ''}
        autosize
        onChange={(v) => onChange(v)}
      />
    )
  }
  return (
    <InputText
      className={inputClass}
      value={value != null ? String(value) : ''}
      autoFocus
      onChange={(v) => onChange(v)}
    />
  )
}

interface Props {
  result: Record<string, any>
  agentBlock?: AgentBlock | null
  formModel?: Record<string, any>
  /** From current activity block — same Sets as the request form page. */
  hiddenFieldIds?: Set<string>
  readOnly?: boolean
  readOnlyFieldIds?: Set<string>
  workflow?: any
  onFieldChange?: (fieldId: string, value: any) => void
}

const QualifyAgentResultView = ({
  agentBlock,
  formModel = {},
  hiddenFieldIds,
  readOnly = false,
  readOnlyFieldIds,
  result,
  workflow,
  onFieldChange,
}: Props) => {
  const { t } = useLingui()
  const formFields = useMemo(() => collectFormFields(workflow), [workflow])
  const tableFields = useMemo(
    () => collectFormTableFields(workflow),
    [workflow],
  )

  const viewModel = useMemo(
    () => buildQualifierViewModel(result, formFields, tableFields),
    [formFields, result, tableFields],
  )

  const aiInsightSummary = useMemo(
    () => resolveAiInsightSummary(result, viewModel.longTextEntries),
    [result, viewModel.longTextEntries],
  )

  const [draftTables, setDraftTables] = useState<
    Record<string, Record<string, any>[]>
  >({})
  const [activeEditId, setActiveEditId] = useState<string | null>(null)

  const qualifyStatus = qualifyDecisionStyle(viewModel.qualify)

  const canEditField = (field: any | null) =>
    canEditAgentFormField(field, {
      hiddenFieldIds,
      readOnly,
      readOnlyFieldIds,
      onFieldChange,
    })

  const canViewField = (field: any | null) =>
    canViewAgentFormField(field, hiddenFieldIds)

  const resolveDisplayValue = (
    field: any | null,
    fallback: unknown,
    resultKey?: string,
  ) => {
    if (field) {
      const id = getFieldId(field)
      const fromForm = formModel?.[id]
      if (fromForm !== undefined && fromForm !== null && fromForm !== '') {
        return fromForm
      }
    }
    if (
      resultKey &&
      formModel?.[resultKey] !== undefined &&
      formModel?.[resultKey] !== null &&
      formModel?.[resultKey] !== ''
    ) {
      return formModel[resultKey]
    }
    return fallback
  }

  const writeField = (field: any | null, value: any, resultKey?: string) => {
    if (!onFieldChange) return
    if (field) {
      onFieldChange(getFieldId(field), value)
      return
    }
    if (resultKey) onFieldChange(resultKey, value)
  }

  const writeTable = (field: any | null, rows: Record<string, any>[]) => {
    if (!field) return
    const id = getFieldId(field)
    setDraftTables((prev) => ({ ...prev, [id]: rows }))
    onFieldChange?.(id, rows)
  }

  const resolveScalarEntry = (entry: QualifierScalarEntry) => {
    const raw = stringifyScalar(
      resolveDisplayValue(entry.field, entry.value, entry.resultKey),
    )
    const canEdit = entry.field ? canEditField(entry.field) : false
    return {
      canEdit,
      display: formatFieldDisplay(raw),
      raw,
    }
  }

  const renderScalarEditor = (
    entry: QualifierScalarEntry,
    raw: string,
    compact = false,
  ) => {
    const field = entry.field || {
      id: entry.resultKey,
      label: entry.label,
      type: entry.isLongText ? 'LONG_TEXT' : 'SHORT_TEXT',
    }

    if (entry.isStringList) {
      return (
        <ScalarEditor
          compact={compact}
          field={field}
          value={Array.isArray(entry.value) ? entry.value.join(', ') : raw}
          onChange={(v) =>
            writeField(
              entry.field,
              String(v)
                .split(',')
                .map((s) => s.trim())
                .filter(Boolean),
              entry.resultKey,
            )
          }
        />
      )
    }

    return (
      <ScalarEditor
        compact={compact}
        field={field}
        value={isEmptyDisplay(raw) ? '' : raw}
        onChange={(v) => writeField(entry.field, v, entry.resultKey)}
      />
    )
  }

  const renderScalarHover = (
    entry: QualifierScalarEntry,
    options?: { className?: string; compact?: boolean; inline?: boolean },
  ) => {
    const { canEdit, display, raw } = resolveScalarEntry(entry)
    const fieldId = entry.field ? getFieldId(entry.field) : entry.resultKey

    return (
      <HoverEditShell
        activeEditId={activeEditId}
        canEdit={canEdit}
        className={options?.className}
        editor={renderScalarEditor(entry, raw, options?.compact)}
        fieldId={fieldId}
        inline={options?.inline}
        label={controlLabel(entry.field, entry.label)}
        onActivate={setActiveEditId}
      >
        {options?.compact ? (
          <span>{display}</span>
        ) : (
          <span className='leading-relaxed'>{display || raw}</span>
        )}
      </HoverEditShell>
    )
  }

  const resolveTableRows = (table: QualifierTableEntry) => {
    const field = ensureOnDemandTable(table.field)
    const id = getFieldId(field)
    if (draftTables[id]) return draftTables[id]
    return resolveTableValue(formModel, field, table.rows)
  }

  const headerEntries = [viewModel.titleEntry, ...viewModel.metaEntries].filter(
    (entry): entry is QualifierScalarEntry =>
      !!entry &&
      !isAiInsightEntry(entry) &&
      !isRulesAppliedEntry(entry) &&
      (!entry.field || canViewField(entry.field)),
  )

  // Reasoning block: the long texts, then the cited reasons as a list and the rules as chips (not a table / header field).
  const reasoningEntries = viewModel.longTextEntries.filter(
    (entry) =>
      !isAiInsightEntry(entry) && (!entry.field || canViewField(entry.field)),
  )
  const citedTable = viewModel.tables.find((table) =>
    isCitedReasonsLabel(table.label),
  )
  const citedReasons =
    citedTable && (!citedTable.field || canViewField(citedTable.field))
      ? citedTable.rows.map(toCitedReason).filter((r) => r.text)
      : []
  const rulesEntry = [viewModel.titleEntry, ...viewModel.metaEntries].find(
    (entry): entry is QualifierScalarEntry =>
      !!entry && isRulesAppliedEntry(entry),
  )
  const appliedRules = rulesEntry ? splitRules(rulesEntry.value) : []

  const renderHeaderField = (entry: QualifierScalarEntry) => {
    const resolved = resolveScalarEntry(entry)
    const label = controlLabel(entry.field, entry.label) || entry.label
    return (
      <div
        className='flex min-w-0 flex-nowrap items-baseline gap-1.5 text-left text-sm leading-5 font-normal text-gray-12'
        key={entry.resultKey}
      >
        <span className='shrink-0 font-bold whitespace-nowrap'>{label}:</span>
        <HoverEditShell
          activeEditId={activeEditId}
          canEdit={resolved.canEdit}
          className='min-w-0 flex-1 overflow-hidden'
          editor={renderScalarEditor(entry, resolved.raw, true)}
          fieldId={entry.field ? getFieldId(entry.field) : entry.resultKey}
          label={label}
          onActivate={setActiveEditId}
        >
          <TruncatedExpandText
            className='w-full'
            value={resolved.display || 'NA'}
          />
        </HoverEditShell>
      </div>
    )
  }

  return (
    <div className='flex min-w-0 flex-col gap-4'>
      <div className='grid min-w-0 grid-cols-1 items-start gap-x-4 gap-y-2 sm:grid-cols-[minmax(0,1fr)_auto]'>
        <div className='grid min-w-0 grid-cols-1 items-start gap-x-6 gap-y-2.5 text-left sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]'>
          {headerEntries.map(renderHeaderField)}
        </div>

        <div className='flex shrink-0 flex-col items-start gap-1 sm:items-end'>
          {viewModel.qualify ? (
            <div
              className={cn(
                'mb-2 flex items-center gap-1.5 rounded-full border px-3 py-1 text-sm leading-5 font-bold',
                qualifyStatus.className,
              )}
            >
              <Icon className='h-4 w-4' icon={qualifyStatus.icon} />
              {qualifyStatus.label.toUpperCase()}
            </div>
          ) : null}
          {viewModel.confidence != null && viewModel.confidence !== '' ? (
            <div
              className={cn(
                'flex items-center gap-1 text-xs leading-5 font-semibold',
                confidenceToneClass(viewModel.confidence),
              )}
            >
              <Popover
                position='bottom-end'
                width={380}
                target={
                  <button
                    aria-label={t`AI Insights`}
                    className='inline-flex size-5 items-center justify-center rounded-md transition-colors hover:bg-gray-3 hover:text-gray-12 active:scale-95'
                    type='button'
                  >
                    <Icon className='h-3.5 w-3.5' icon='tabler:info-circle' />
                  </button>
                }
              >
                <div className='flex max-h-[min(22rem,70vh)] flex-col gap-2.5 overflow-y-auto p-3.5'>
                  <div className='flex items-center gap-2 border-b border-gray-3 pb-2'>
                    <AiBrandIcon className='size-4 text-primary-9' />
                    <span className='text-sm font-semibold text-gray-12'>
                      {t`AI Insights`}
                    </span>
                  </div>
                  <p className='text-justify text-[13px] leading-relaxed font-medium text-gray-12'>
                    {aiInsightSummary ||
                      t`No decision details available for this request.`}
                  </p>
                </div>
              </Popover>
              {String(viewModel.confidence)}% {viewModel.confidenceLabel}
            </div>
          ) : null}
        </div>
      </div>

      {reasoningEntries.length > 0 ||
      citedReasons.length > 0 ||
      appliedRules.length > 0 ? (
        <section
          aria-label={t`Reasoning`}
          className='animate-in fade-in flex flex-col gap-3 duration-300'
        >
          {reasoningEntries.map((entry) => {
            const { canEdit, display, raw } = resolveScalarEntry(entry)
            const fieldId = entry.field
              ? getFieldId(entry.field)
              : entry.resultKey
            return (
              <div className='min-w-0' key={entry.resultKey}>
                <HoverEditShell
                  activeEditId={activeEditId}
                  canEdit={canEdit}
                  editor={renderScalarEditor(entry, raw)}
                  fieldId={fieldId}
                  label={controlLabel(entry.field, entry.label)}
                  heading={
                    <h4 className='mb-1.5 text-sm font-semibold text-gray-13'>
                      {entry.label}
                    </h4>
                  }
                  onActivate={setActiveEditId}
                >
                  <p className='block w-full text-13 leading-relaxed whitespace-pre-wrap text-gray-12'>
                    {display || raw}
                  </p>
                </HoverEditShell>
              </div>
            )
          })}

          {citedReasons.length > 0 ? (
            <div className='min-w-0'>
              <h5 className='mb-1 text-13 font-semibold text-gray-12'>
                {t`Cited reasons`}
              </h5>
              <ul className='flex list-disc flex-col gap-2 pl-5 text-13 leading-relaxed text-gray-12'>
                {citedReasons.map((reason, index) => (
                  <li key={`${reason.text}-${index}`}>
                    {reason.text}
                    {reason.rule ? (
                      <RuleChip className='ml-2' value={reason.rule} />
                    ) : null}
                    {reason.quote ? (
                      <figure className='mt-1 border-l-2 border-gray-5 pl-3 text-12 text-gray-11'>
                        <blockquote className='italic'>
                          {reason.quote}
                        </blockquote>
                        {reason.source ? (
                          <figcaption className='mt-0.5 text-gray-9'>
                            {reason.source}
                          </figcaption>
                        ) : null}
                      </figure>
                    ) : reason.source ? (
                      <span className='mt-0.5 block text-12 text-gray-9'>
                        {reason.source}
                      </span>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {appliedRules.length > 0 ? (
            <div className='min-w-0'>
              <h5 className='mb-1 text-13 font-semibold text-gray-12'>
                {t`Rules applied`}
              </h5>
              <div className='flex flex-wrap gap-1.5'>
                {appliedRules.map((rule) => (
                  <RuleChip key={rule} value={rule} />
                ))}
              </div>
            </div>
          ) : null}
        </section>
      ) : null}

      {viewModel.flagEntries.map((entry) => {
        if (entry.field && !canViewField(entry.field)) return null
        const flags = Array.isArray(entry.value)
          ? entry.value.map(String)
          : String(entry.value || '')
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean)
        if (!flags.length) return null

        return (
          <div className='flex flex-col gap-1.5' key={entry.resultKey}>
            <HoverEditShell
              activeEditId={activeEditId}
              canEdit={entry.field ? canEditField(entry.field) : false}
              editor={renderScalarEditor(entry, flags.join(', '))}
              fieldId={entry.field ? getFieldId(entry.field) : entry.resultKey}
              label={controlLabel(entry.field, entry.label)}
              heading={
                <h4 className='text-sm font-semibold text-gray-12'>
                  {entry.label}
                </h4>
              }
              onActivate={setActiveEditId}
            >
              <div className='flex flex-wrap gap-2'>
                {flags.map((flag: string, i: number) => (
                  <span
                    className='inline-flex items-center gap-1 rounded-md border border-orange-3 bg-orange-2 px-2 py-1 text-xs font-semibold text-orange-10'
                    key={`${flag}-${i}`}
                  >
                    <Icon className='h-3 w-3' icon='tabler:flag' />
                    {flag}
                  </span>
                ))}
              </div>
            </HoverEditShell>
          </div>
        )
      })}

      {viewModel.tables.map((table) => {
        // Drawn as a list in the reasoning block.
        if (table === citedTable) return null
        const field = ensureOnDemandTable(table.field)
        const rows = resolveTableRows(table)
        const editable =
          !readOnly &&
          Boolean(onFieldChange) &&
          (table.field ? canEditField(table.field) : false)
        if (table.field && !canViewField(table.field)) return null
        const kind = qualifierTableKind(table.label)
        const matchedTable =
          kind === 'excluded'
            ? viewModel.tables.find(
                (entry) => qualifierTableKind(entry.label) === 'matched',
              )
            : null
        const excludedTable =
          kind === 'matched'
            ? viewModel.tables.find(
                (entry) => qualifierTableKind(entry.label) === 'excluded',
              )
            : null
        const columns = field.settings?.specific?.tableColumns || []
        const matchedColumns =
          kind === 'excluded' && matchedTable
            ? ensureOnDemandTable(matchedTable.field).settings?.specific
                ?.tableColumns || []
            : columns
        const displayRows =
          kind === 'excluded' && columns.length
            ? rows.map((row, rowIndex) =>
                projectRowOntoColumns(row, columns, matchedColumns, rowIndex),
              )
            : rows
        const visibleRows =
          kind === 'excluded'
            ? dedupeQualifierRows(
                normalizeAgentTableRows(displayRows, columns),
                columns,
              )
            : normalizeAgentTableRows(displayRows, columns)

        if (!rows.length && !editable) return null

        return (
          <AgentFlatTable
            allowAddRow={kind !== 'excluded' && kind !== 'hold'}
            allowDelete={kind !== 'excluded'}
            columns={columns}
            key={table.resultKey}
            readOnly={!editable}
            rows={visibleRows}
            title={table.label}
            icon={
              kind === 'matched'
                ? 'tabler:circle-check'
                : kind === 'excluded'
                  ? 'tabler:circle-x'
                  : 'tabler:table'
            }
            iconClassName={
              kind === 'matched'
                ? 'text-green-11'
                : kind === 'excluded'
                  ? 'text-red-11'
                  : 'text-[var(--primary-9)]'
            }
            onChange={(nextRows) => writeTable(field, nextRows)}
            onMoveRow={
              editable && matchedTable
                ? (row) => {
                    const matchedField = ensureOnDemandTable(matchedTable.field)
                    const matchedColumns =
                      matchedField.settings?.specific?.tableColumns || []
                    const matchedRows = resolveTableRows(matchedTable).filter(
                      (matchedRow) =>
                        Object.entries(matchedRow).some(
                          ([key, value]) =>
                            !key.startsWith('_') &&
                            String(value ?? '').trim() !== '',
                        ),
                    )
                    const moved = projectRowOntoColumns(
                      row,
                      matchedColumns,
                      columns,
                    )
                    moved._rowId = `row-${Date.now()}`
                    writeTable(matchedField, [...matchedRows, moved])
                  }
                : undefined
            }
            onRemoveRow={
              editable && excludedTable
                ? (row) => {
                    const excludedField = ensureOnDemandTable(
                      excludedTable.field,
                    )
                    const excludedColumns =
                      excludedField.settings?.specific?.tableColumns || []
                    const excludedRows = resolveTableRows(excludedTable).map(
                      (excludedRow) =>
                        projectRowOntoColumns(
                          excludedRow,
                          excludedColumns,
                          columns,
                        ),
                    )
                    writeTable(excludedField, [
                      ...excludedRows,
                      projectRowOntoColumns(row, excludedColumns, columns),
                    ])
                  }
                : undefined
            }
          />
        )
      })}
    </div>
  )
}

export default QualifyAgentResultView
