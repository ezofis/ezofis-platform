import type { KeyboardEvent, ReactNode } from 'react'
import { useLingui } from '@lingui/react/macro'
import { useEffect, useImperativeHandle, useRef, useState } from 'react'
import type { RowSize } from '@/components/base/data-table/types'
import {
  addDataTableRow,
  type DataTable,
  type DataTableColumn,
  type DataTableColumnType,
  type DataTableNestedRows,
  type DataTableRow,
  type DataTableRowValue,
  updateDataTableRow,
} from '@/api/v6/dataTables'
import Alert from '@/components/base/Alert'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import ConfirmDialog from '@/components/base/ConfirmDialog'
import EmptyState from '@/components/base/EmptyState'
import Icon from '@/components/base/icon/Icon'
import InputCheckbox from '@/components/base/inputs/InputCheckbox'
import InputText from '@/components/base/inputs/InputText'
import Menu from '@/components/base/menu/Menu'
import MenuItem from '@/components/base/menu/MenuItem'
import Modal from '@/components/base/Modal'
import showToast from '@/components/base/toast/showToast'
import cn from '@/utils/cn'
import { formatDatetime } from '@/utils/dayjs'
import NestedImportStrip from './NestedImportStrip'
import SlaStepsField, { newStep, slaStepsProblem } from './SlaStepsField'
import TableCellInput from './TableCellInput'
import { columnTypeIcon, columnTypeLabel, newId } from './tableChat'
import {
  COLUMN_TYPE_OPTIONS,
  innerColumns,
  isSyncedSource,
  toNestedRows,
} from './tableHelpers'
import { exportRowsFile, mergeRows } from './tableRowsFile'

export type TableEntriesGridHandle = {
  /** Adds an empty row after the last one and puts the cursor in it. */
  addRow: () => void
  /** Rows typed but not saved yet. */
  getUnsavedCount: () => number
  /** Saves every row typed so far; false when one could not be saved. */
  saveAll: () => Promise<boolean>
}

/** A column being added before position `index`. */
type NewColumn = { index: number; label: string; type: DataTableColumnType }

/** A row being added: shown after row `afterId`, else at the end. */
type NewRow = { afterId: null | string; id: string }

type Values = Record<string, DataTableRowValue>

/** Lists and menus in the popup open above it. */
const ABOVE_MODAL = 30010

const ROW_HEIGHTS: Record<RowSize, string> = {
  comfortable: 'h-14',
  compact: 'h-9',
  default: 'h-11',
}

const isEmpty = (value: DataTableRowValue | undefined) =>
  value === null ||
  value === undefined ||
  (Array.isArray(value) ? value.length === 0 : String(value).trim() === '')

/** Whether a value of the row holds the text (given in lower case). */
const holdsText = (row: DataTableRow, needle: string) =>
  Object.values(row.values).some((value) =>
    String(value ?? '')
      .toLowerCase()
      .includes(needle),
  )

/** A row inside a cell, as a row of the grid. */
const toNestedRow = (values: Values): DataTableRow => ({
  id: newId(),
  modifiedAtUtc: '',
  modifiedByName: null,
  values,
})

/** The columns inside a Table column, else those its rows already have. */
const missingColumns = (columns: DataTableColumn[], values: Values) =>
  columns.filter(
    (column) =>
      column.required &&
      column.type !== 'BOOLEAN' &&
      (column.type === 'TABLE'
        ? !toNestedRows(values[column.key]).length
        : isEmpty(values[column.key])),
  )

const inputValue = (type: DataTableColumnType, value: DataTableRowValue) => {
  const text = isEmpty(value) ? '' : String(value)
  if (type === 'DATE') return text.slice(0, 10)
  if (type === 'DATETIME') return text.slice(0, 16)
  return text
}

const displayValue = (column: DataTableColumn, value: DataTableRowValue) => {
  if (isEmpty(value)) return '-'
  if (column.type === 'BOOLEAN')
    return value === true || value === 'true' ? '✓' : '✗'
  if (column.type === 'DATE') return formatDatetime(String(value))
  if (column.type === 'DATETIME')
    return formatDatetime(String(value), 'datetime')
  if (column.type === 'CURRENCY' && !Number.isNaN(Number(value)))
    return Number(value).toLocaleString(undefined, {
      maximumFractionDigits: 2,
      minimumFractionDigits: 2,
    })
  return String(value)
}

/**
 * A table's rows as an editable grid: cells are typed in place and a row saves when the cursor leaves it. Table cells open
 * in a popup. The table's managers also add, rename, retype and remove columns in the heading.
 */
export default function TableEntriesGrid({
  isLoading,
  isNested = false,
  model,
  ref,
  rows,
  rowSize,
  search = '',
  visibleColumns,
  onColumnsChange,
  onDelete,
  onRowAdded,
  onRowSaved,
}: {
  isLoading: boolean
  /** The rows inside a cell, in its popup: they are saved with the row they belong to. */
  isNested?: boolean
  model: DataTable
  ref?: React.Ref<TableEntriesGridHandle>
  rows: DataTableRow[]
  rowSize: RowSize
  /** Only rows holding this text are shown. */
  search?: string
  /** Shown columns in order: column keys, "__modifiedAt" and "__modifiedBy". */
  visibleColumns: string[]
  /** Saves the table with changed columns; false when it could not be saved. */
  onColumnsChange: (
    change: (columns: DataTableColumn[]) => DataTableColumn[],
  ) => Promise<boolean>
  onDelete: (ids: string[]) => void
  onRowAdded: (row: DataTableRow, afterId: null | string) => void
  onRowSaved: (row: DataTableRow) => void
}) {
  const { i18n, t } = useLingui()
  const { columns, permissions } = model
  const isSla = model.source.type === 'SLA'
  // Rows and columns of a synced table come from its source.
  const synced = isSyncedSource(model.source.type)
  const canEdit = permissions.canEdit && !synced
  const canAdd = permissions.canAdd && !synced
  const canDelete = permissions.canDelete && !synced
  // An SLA reads its columns by name, so they stay as they are.
  const canChangeColumns =
    permissions.canManage && model.source.type === 'MANUAL'
  // The checkbox and delete icon columns.
  const hasRowActions = canAdd || canDelete

  const boxRef = useRef<HTMLDivElement>(null)
  const [newRows, setNewRows] = useState<NewRow[]>(() =>
    // An empty popup opens with a row to fill in.
    isNested && canAdd && !rows.length ? [{ afterId: null, id: newId() }] : [],
  )
  const [edits, setEdits] = useState<Record<string, Values>>({})
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [savingIds, setSavingIds] = useState<string[]>([])
  const [selected, setSelected] = useState<string[]>([])
  const [nested, setNested] = useState<null | {
    column: DataTableColumn
    rowId: string
    rows: DataTableRow[]
    showErrors: boolean
  }>(null)
  const nestedRef = useRef<TableEntriesGridHandle>(null)
  const [nestedSearch, setNestedSearch] = useState('')
  const [isSearching, setIsSearching] = useState(false)
  const [isImporting, setIsImporting] = useState(false)
  const latestNested = useRef(nested)
  latestNested.current = nested
  const changeNested = (change: (rows: DataTableRow[]) => DataTableRow[]) =>
    setNested((prev) => prev && { ...prev, rows: change(prev.rows) })
  const [newColumn, setNewColumn] = useState<NewColumn | null>(null)
  const [removing, setRemoving] = useState<DataTableColumn | null>(null)
  // The column being saved: its heading shows a spinner.
  const [savingColumn, setSavingColumn] = useState<null | string>(null)
  const isSavingColumns = savingColumn !== null
  const removingLabel = removing?.label ?? ''

  // Saving runs after the cursor has moved on, so it reads the latest state here.
  const latest = useRef({ columns, edits, newRows, rows })
  latest.current = { columns, edits, newRows, rows }
  const saves = useRef(new Map<string, Promise<boolean>>())
  // The popup takes the cursor out of the row it belongs to.
  const popupRowId = useRef<null | string>(null)

  const selectedRows = selected.filter((id) =>
    rows.some((row) => row.id === id),
  )
  const selectedCount = selectedRows.length

  // Put the cursor in the first empty field of a row just added.
  const [focusId, setFocusId] = useState<null | string>(null)
  useEffect(() => {
    if (!focusId) return
    const row = boxRef.current?.querySelector(`[data-row="${focusId}"]`)
    const cell = row?.querySelector<HTMLElement>('[data-cell]')
    if (!row || !cell) return
    row.scrollIntoView?.({ block: 'nearest' })
    cell.focus()
    setFocusId(null)
  }, [focusId, newRows])

  const addRow = (afterId: null | string = null) => {
    const id = newId()
    setNewRows((prev) => [...prev, { afterId, id }])
    setFocusId(id)
  }
  const discard = (id: string) => {
    setNewRows((prev) => prev.filter((row) => row.id !== id))
    setEdits(({ [id]: _, ...rest }) => rest)
    setErrors(({ [id]: _, ...rest }) => rest)
  }

  const setCell = (rowId: string, key: string, value: DataTableRowValue) =>
    setEdits((prev) => ({ ...prev, [rowId]: { ...prev[rowId], [key]: value } }))

  const runSave = async (rowId: string, patch?: Values): Promise<boolean> => {
    const state = latest.current
    const added = state.newRows.find((row) => row.id === rowId)
    const saved = state.rows.find((row) => row.id === rowId)
    const edit = { ...state.edits[rowId], ...patch }
    const changed = Object.keys(edit).some(
      (key) =>
        String(edit[key] ?? '') !== String(saved?.values[key] ?? '') ||
        Array.isArray(edit[key]),
    )
    if (!changed) {
      // The popup's first row stays, even when opening the popup takes the cursor away.
      if (added && !isNested) discard(rowId)
      else setEdits(({ [rowId]: _, ...rest }) => rest)
      return true
    }
    if (!added && !saved) return true

    const values = { ...saved?.values, ...edit }
    const missing = missingColumns(state.columns, values)[0]
    if (missing) {
      const { label } = missing
      setErrors((prev) => ({ ...prev, [rowId]: t`${label} is required.` }))
      return false
    }
    setSavingIds((prev) => [...prev, rowId])
    try {
      if (added) {
        const row = isNested
          ? toNestedRow(values)
          : await addDataTableRow(model.id, values)
        onRowAdded(row, added.afterId)
        discard(rowId)
      } else {
        onRowSaved(
          isNested
            ? { ...toNestedRow(values), id: rowId }
            : await updateDataTableRow(model.id, rowId, values),
        )
        // What was typed while it saved is still to be saved.
        setEdits((prev) => {
          const { [rowId]: typed = {}, ...rest } = prev
          const left = Object.entries(typed).filter(
            ([key, value]) => value !== edit[key],
          )
          return left.length
            ? { ...rest, [rowId]: Object.fromEntries(left) }
            : rest
        })
        setErrors(({ [rowId]: _, ...rest }) => rest)
      }
      return true
    } catch (error) {
      const message =
        error instanceof Error ? error.message : t`Could not save the entry.`
      setErrors((prev) => ({ ...prev, [rowId]: message }))
      showToast({ message, variant: 'error' })
      return false
    } finally {
      setSavingIds((prev) => prev.filter((id) => id !== rowId))
    }
  }
  /** One save of a row at a time, so a new row is never added twice. */
  const saveRow = async (rowId: string, patch?: Values): Promise<boolean> => {
    const running = saves.current.get(rowId)
    if (running) {
      const isNew = latest.current.newRows.some((row) => row.id === rowId)
      const ok = await running
      if (isNew && ok) return true
    }
    const save = runSave(rowId, patch)
    saves.current.set(rowId, save)
    try {
      return await save
    } finally {
      if (saves.current.get(rowId) === save) saves.current.delete(rowId)
    }
  }

  useImperativeHandle(ref, () => ({
    addRow: () => addRow(),
    saveAll: async () => {
      await Promise.all([...saves.current.values()])
      const results = await Promise.all(
        Object.keys(latest.current.edits).map((id) => saveRow(id)),
      )
      return results.every(Boolean)
    },
    getUnsavedCount: () => Object.keys(latest.current.edits).length,
  }))

  /** Enter goes to the same column of the next row. */
  const onCellKeyDown = (
    event: KeyboardEvent<HTMLElement>,
    rowId: string,
    key: string,
  ) => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Escape') {
      // Back to what was saved.
      setEdits((prev) => {
        const { [key]: _, ...rest } = prev[rowId] ?? {}
        return { ...prev, [rowId]: rest }
      })
      return
    }
    if (event.key !== 'Enter' || event.shiftKey) return
    event.preventDefault()
    const current = event.currentTarget.closest('tr')
    let next = current?.nextElementSibling
    while (next && !next.hasAttribute('data-row'))
      next = next.nextElementSibling
    const cell = next?.querySelector<HTMLElement>(
      `[data-cell="${CSS.escape(key)}"]`,
    )
    if (cell) {
      cell.focus()
    } else if (latest.current.newRows.some((row) => row.id === rowId)) {
      // Typing a list: Enter on the last new row starts another.
      if (Object.values(edits[rowId] ?? {}).some((value) => !isEmpty(value)))
        addRow()
    } else {
      event.currentTarget.blur()
    }
  }

  // ── Rows inside a cell ─────────────────────────────────────────────────────

  const nestedColumn = nested
    ? (columns.find(({ key }) => key === nested.column.key) ?? nested.column)
    : null
  const nestedColumns =
    nested && nestedColumn ? innerColumns(nestedColumn, nested.rows) : []
  const canEditNested =
    nested && newRows.some((row) => row.id === nested.rowId) ? canAdd : canEdit
  const isSteps = isSla && nested?.column.key === 'sla_steps'
  const nestedError = nested ? errors[nested.rowId] : undefined
  // A required field still empty is a warning; a save that failed is an error.
  const isNestedIncomplete = nested
    ? missingColumns(columns, {
        ...rows.find((row) => row.id === nested.rowId)?.values,
        ...edits[nested.rowId],
      }).length > 0
    : false
  const nestedNeedle = nestedSearch.trim().toLowerCase()
  const rowCount = nested?.rows.length ?? 0
  const matchCount =
    nested?.rows.filter((row) => holdsText(row, nestedNeedle)).length ?? 0
  const closeNested = () => {
    popupRowId.current = null
    setNested(null)
    setNestedSearch('')
    setIsSearching(false)
    setIsImporting(false)
  }
  // The popup saves as it goes, like the table: a finished line goes to its row at once.
  const savedNested = useRef<DataTableRow[] | null>(null)
  useEffect(() => {
    const before = savedNested.current
    savedNested.current = nested?.rows ?? null
    if (!nested || !before || before === nested.rows) return
    // Steps are typed straight into the list, so they are saved when the popup closes.
    if (!canEditNested || isSteps) return
    const { column, rowId } = nested
    const rowsIn = nested.rows.map((row) => row.values) as DataTableNestedRows
    setCell(rowId, column.key, rowsIn)
    // A row not yet in the table is added when the popup closes, with all its lines.
    if (!newRows.some((row) => row.id === rowId))
      void saveRow(rowId, { [column.key]: rowsIn })
    // Only a change of the lines saves.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nested?.rows])

  /** Saves what is left and closes. A line that cannot be saved is pointed out once; closing again leaves it out. */
  const finishNested = async () => {
    if (!nested || !canEditNested) {
      closeNested()
      return
    }
    // The line being typed in comes first.
    const complete = (await nestedRef.current?.saveAll()) ?? true
    // Its result is in the next render.
    await new Promise((resolve) => window.setTimeout(resolve))
    const current = latestNested.current
    if (!current) return
    const rowsIn = current.rows.map((row) => row.values) as DataTableNestedRows
    const problem = isSteps ? slaStepsProblem(rowsIn) : null
    if ((!complete || problem) && !current.showErrors) {
      setNested({ ...current, showErrors: true })
      if (problem) showToast({ message: i18n._(problem), variant: 'error' })
      return
    }
    const { column, rowId } = current
    const isNewRow = latest.current.newRows.some((row) => row.id === rowId)
    closeNested()
    if (problem || !(isSteps || isNewRow)) return
    // A new row nothing was added to stays unsaved.
    if (!rowsIn.length && isNewRow) return
    setCell(rowId, column.key, rowsIn)
    void saveRow(rowId, { [column.key]: rowsIn })
  }

  // ── Columns ────────────────────────────────────────────────────────────────

  const changeColumns = async (
    key: string,
    change: (columns: DataTableColumn[]) => DataTableColumn[],
  ) => {
    setSavingColumn(key)
    const ok = await onColumnsChange(change)
    setSavingColumn(null)
    return ok
  }
  const patchColumn = (key: string, patch: Partial<DataTableColumn>) =>
    changeColumns(key, (all) =>
      all.map((column) =>
        column.key === key ? { ...column, ...patch } : column,
      ),
    )
  const addColumn = (index: number) =>
    setNewColumn({ index, label: '', type: 'TEXT' })
  const saveNewColumn = async (label: string) => {
    if (!newColumn || isSavingColumns) return
    const name = label.trim()
    if (!name) {
      setNewColumn(null)
      return
    }
    const { index, type } = newColumn
    // Placed next to the same column even if someone else changed the columns meanwhile.
    const beforeKey = columns[index]?.key
    const ok = await changeColumns('__new', (all) => {
      const found = all.findIndex((column) => column.key === beforeKey)
      const next = [...all]
      next.splice(found < 0 ? all.length : found, 0, {
        key: '',
        label: name,
        required: false,
        type,
      })
      return next
    })
    if (ok) setNewColumn(null)
  }

  const shown = visibleColumns.flatMap((id) => {
    const column = columns.find(({ key }) => key === id)
    return column ? [column] : []
  })
  const hasModifiedAt = visibleColumns.includes('__modifiedAt')
  const hasModifiedBy = visibleColumns.includes('__modifiedBy')
  // Where the column being added shows up.
  const newAt = newColumn
    ? (() => {
        const before = columns[newColumn.index]?.key
        const at = shown.findIndex(({ key }) => key === before)
        return at < 0 ? shown.length : at
      })()
    : -1
  type Slot = DataTableColumn | null
  const slots: Slot[] = newColumn
    ? [...shown.slice(0, newAt), null, ...shown.slice(newAt)]
    : shown
  // The delete icons' column covers the right border of the column before it.
  const isLastColumn = (index: number) =>
    index === slots.length - 1 && !hasModifiedAt && !hasModifiedBy
  const positionOf = (key: string) =>
    columns.findIndex((column) => column.key === key)

  const needle = search.trim().toLowerCase()
  // A row with something still to save stays in sight.
  const shownRows = needle
    ? rows.filter((row) => edits[row.id] || holdsText(row, needle))
    : rows
  const items: Array<{ id: string; row: DataTableRow | null }> = shownRows.map(
    (row) => ({ id: row.id, row }),
  )
  for (const { afterId, id } of newRows) {
    const at = afterId ? items.findIndex((item) => item.id === afterId) : -1
    items.splice(at < 0 ? items.length : at + 1, 0, { id, row: null })
  }

  const height = ROW_HEIGHTS[rowSize]
  const colSpan =
    slots.length +
    (hasRowActions ? 2 : 0) +
    (hasModifiedAt ? 1 : 0) +
    (hasModifiedBy ? 1 : 0)
  const headClass =
    'sticky top-0 z-20 border-r border-b border-gray-4 bg-gray-2 p-0 text-left text-13 font-semibold text-gray-12'
  // A global style takes the line under the last row away.
  const cellClass = 'border-r border-b! border-gray-3 p-0 text-13 text-gray-12'

  const typeMenu = (
    type: DataTableColumnType,
    onPick: (type: DataTableColumnType) => void,
    disabled: boolean,
    isSaving: boolean,
  ) =>
    isSaving ? (
      <span
        aria-label={t`Saving...`}
        className='flex size-7 shrink-0 items-center justify-center'
        role='status'
      >
        <Icon
          className='size-4 animate-spin text-primary-11'
          name='lucide:loader-circle'
        />
      </span>
    ) : (
      <Menu
        position='bottom-start'
        width={190}
        zIndex={isNested ? ABOVE_MODAL : undefined}
        target={
          <button
            aria-label={t`Column type: ${i18n._(columnTypeLabel(type))}`}
            className='flex size-6 items-center justify-center rounded-md text-primary-11 transition-colors hover:bg-primary-3 disabled:pointer-events-none'
            disabled={disabled}
            title={i18n._(columnTypeLabel(type))}
            type='button'
          >
            <Icon className='size-4' name={columnTypeIcon(type)} />
          </button>
        }
      >
        <>
          {COLUMN_TYPE_OPTIONS.filter(
            (option) => !isNested || option.id !== 'TABLE',
          ).map((option) => (
            <MenuItem
              icon={option.icon}
              key={option.id}
              label={i18n._(option.label)}
              onClick={() => onPick(option.id)}
            />
          ))}
        </>
      </Menu>
    )

  const plus = (label: string, className: string, onClick: () => void) => (
    <button
      aria-label={label}
      title={label}
      type='button'
      className={cn(
        'absolute z-30 flex size-5 items-center justify-center rounded-full border border-primary-7 bg-surface text-primary-11 opacity-0 shadow-sm transition-opacity hover:bg-primary-3 focus-visible:opacity-100',
        className,
      )}
      onClick={onClick}
    >
      {/* Fills the circle, so both scale together when the page is zoomed out. */}
      <Icon className='size-full p-0.5' name='lucide:plus' />
    </button>
  )

  return (
    <div className='flex h-full min-h-0 flex-col overflow-hidden rounded-xl border border-gray-4 bg-surface shadow-sm'>
      {selectedCount ? (
        <div className='flex shrink-0 items-center gap-3 border-b border-gray-4 bg-primary-2 px-4 py-2 text-13 text-gray-12'>
          <span className='mr-auto'>{t`${selectedCount} selected`}</span>
          <Button
            color='gray'
            label={t`Clear`}
            size='sm'
            variant='ghost'
            onClick={() => setSelected([])}
          />
          <Button
            color='red'
            icon='lucide:trash-2'
            label={t`Delete`}
            size='sm'
            variant='outline'
            onClick={() => onDelete(selectedRows)}
          />
        </div>
      ) : null}
      <div className='isolate min-h-0 flex-1 overflow-auto' ref={boxRef}>
        <table className='min-w-full border-separate border-spacing-0'>
          <thead>
            <tr>
              {hasRowActions ? (
                <th className={cn(headClass, 'left-0 z-[300] w-px')}>
                  <div className='relative flex h-11 w-12 items-center justify-center'>
                    {canDelete && rows.length ? (
                      <InputCheckbox
                        aria-label={t`Select all entries`}
                        checked={selectedCount === rows.length}
                        indeterminate={
                          selectedCount > 0 && selectedCount < rows.length
                        }
                        onChange={(checked) =>
                          setSelected(
                            checked ? shownRows.map((row) => row.id) : [],
                          )
                        }
                      />
                    ) : null}
                    {canChangeColumns && !newColumn
                      ? plus(
                          t`Add a column at the start`,
                          'top-3 -right-2.5 opacity-100',
                          () => addColumn(0),
                        )
                      : null}
                  </div>
                </th>
              ) : null}
              {slots.map((column, index) =>
                column === null ? (
                  <th
                    className={cn(headClass, 'bg-primary-2')}
                    key='__new'
                    style={{ zIndex: 100 + slots.length - index }}
                  >
                    <div className='flex h-11 min-w-52 items-center gap-1 px-2'>
                      {typeMenu(
                        newColumn!.type,
                        (type) =>
                          setNewColumn((prev) => prev && { ...prev, type }),
                        isSavingColumns,
                        savingColumn === '__new',
                      )}
                      <input
                        aria-label={t`New column name`}
                        className='h-8 min-w-0 flex-1 rounded-md border border-primary-8 bg-surface px-2 text-13 font-medium outline-none placeholder:font-normal placeholder:text-gray-10'
                        disabled={isSavingColumns}
                        maxLength={100}
                        placeholder={t`Column name`}
                        value={newColumn!.label}
                        autoFocus
                        onBlur={(event) => {
                          // Choosing the type is still part of adding it.
                          if (
                            !event.currentTarget
                              .closest('th')
                              ?.contains(event.relatedTarget)
                          )
                            void saveNewColumn(event.target.value)
                        }}
                        onChange={(event) => {
                          const label = event.target.value
                          setNewColumn((prev) => prev && { ...prev, label })
                        }}
                        onKeyDown={(event) => {
                          if (event.key === 'Escape') setNewColumn(null)
                          if (
                            event.key === 'Enter' &&
                            !event.nativeEvent.isComposing
                          )
                            void saveNewColumn(event.currentTarget.value)
                        }}
                      />
                      <IconButton
                        ariaLabel={t`Cancel`}
                        color='gray'
                        icon='lucide:x'
                        size='sm'
                        variant='ghost'
                        onClick={() => setNewColumn(null)}
                      />
                    </div>
                  </th>
                ) : (
                  <th
                    className={cn(headClass)}
                    key={column.key}
                    style={{ zIndex: 100 + slots.length - index }}
                  >
                    <div className='relative flex h-11 min-w-52 items-center gap-0.5 pr-2 pl-2.5'>
                      {typeMenu(
                        column.type,
                        (type) => {
                          if (type !== column.type)
                            void patchColumn(column.key, { type })
                        },
                        // Rows inside a cell can't turn into a single value, or back.
                        !canChangeColumns ||
                          column.type === 'TABLE' ||
                          isSavingColumns,
                        savingColumn === column.key,
                      )}
                      {canChangeColumns ? (
                        <HeadingInput
                          ariaLabel={t`Column name`}
                          disabled={isSavingColumns}
                          value={column.label}
                          onSave={(label) => patchColumn(column.key, { label })}
                        />
                      ) : (
                        <span
                          className='min-w-0 flex-1 truncate px-1'
                          title={column.label}
                        >
                          {column.label}
                        </span>
                      )}
                      {canChangeColumns && columns.length > 1 ? (
                        <IconButton
                          ariaLabel={t`Remove column`}
                          color='red'
                          disabled={isSavingColumns}
                          icon='lucide:trash-2'
                          size='sm'
                          tooltip={t`Remove column`}
                          variant='ghost'
                          className={cn(
                            'shrink-0',
                            isLastColumn(index) ? 'mr-5' : 'mr-0.5',
                          )}
                          onClick={() => setRemoving(column)}
                        />
                      ) : null}
                      {canChangeColumns && !newColumn
                        ? plus(
                            t`Add a column here`,
                            cn(
                              'top-3 opacity-100',
                              isLastColumn(index) ? 'right-1' : '-right-2.5',
                            ),
                            () => addColumn(positionOf(column.key) + 1),
                          )
                        : null}
                    </div>
                  </th>
                ),
              )}
              {hasModifiedAt ? (
                <th className={headClass}>
                  <span className='block w-48 truncate px-4'>{t`Modified At`}</span>
                </th>
              ) : null}
              {hasModifiedBy ? (
                <th className={headClass}>
                  <span className='block w-40 truncate px-4'>{t`Modified By`}</span>
                </th>
              ) : null}
              {hasRowActions ? (
                <th
                  className={cn(
                    headClass,
                    'right-0 z-[300] w-px border-r-0 border-l',
                  )}
                >
                  <div className='h-11 w-12' />
                </th>
              ) : null}
            </tr>
          </thead>
          <tbody>
            {items.map(({ id, row }) => {
              const values: Values = { ...row?.values, ...edits[id] }
              const isNew = !row
              const editable = isNew ? canAdd : canEdit
              // A row whose popup is open shows its problem there, not behind it.
              const error = nested?.rowId === id ? undefined : errors[id]
              const isSaving = savingIds.includes(id)
              const isSelected = selected.includes(id)
              const missingKeys = error
                ? missingColumns(columns, values).map(({ key }) => key)
                : []
              return (
                <RowGroup colSpan={colSpan} error={error} key={id}>
                  <tr
                    className='group/row hover:bg-gray-2'
                    data-row={id}
                    onBlur={(event) => {
                      if (event.currentTarget.contains(event.relatedTarget))
                        return
                      // Another window, or this row's own popup.
                      if (!document.hasFocus() || popupRowId.current === id)
                        return
                      void saveRow(id)
                    }}
                  >
                    {hasRowActions ? (
                      <td
                        className={cn(
                          cellClass,
                          'sticky left-0 z-10 bg-surface group-hover/row:z-20 group-hover/row:bg-gray-2',
                        )}
                      >
                        <div
                          className={cn(
                            'relative flex w-12 items-center justify-center',
                            height,
                          )}
                        >
                          {isSaving ? (
                            <Icon
                              className='size-4 animate-spin text-primary-11'
                              name='lucide:loader-circle'
                            />
                          ) : isNew ? (
                            <Icon
                              className='size-3.5 text-primary-11'
                              name='lucide:pencil'
                            />
                          ) : canDelete ? (
                            <InputCheckbox
                              aria-label={t`Select entry`}
                              checked={isSelected}
                              onChange={(checked) =>
                                setSelected((prev) =>
                                  checked
                                    ? [...prev, id]
                                    : prev.filter((item) => item !== id),
                                )
                              }
                            />
                          ) : null}
                          {canAdd && !isNew
                            ? plus(
                                t`Add a row here`,
                                '-bottom-2.5 left-3.5 group-hover/row:opacity-100',
                                () => addRow(id),
                              )
                            : null}
                        </div>
                      </td>
                    ) : null}
                    {slots.map((column) =>
                      column === null ? (
                        <td
                          className={cn(cellClass, 'bg-primary-2')}
                          key='__new'
                        />
                      ) : (
                        <td
                          key={column.key}
                          className={cn(
                            cellClass,
                            'focus-within:shadow-[inset_0_0_0_2px_var(--primary-8)]',
                            missingKeys.includes(column.key) && 'bg-red-2',
                          )}
                        >
                          <EntryCell
                            autoFocus={isNested && isNew && column === shown[0]}
                            column={column}
                            editable={editable && !(isNew && isSaving)}
                            height={height}
                            value={values[column.key] ?? null}
                            onChange={(value) => setCell(id, column.key, value)}
                            onKeyDown={(event) =>
                              onCellKeyDown(event, id, column.key)
                            }
                            onOpenRows={() => {
                              popupRowId.current = id
                              const inside = toNestedRows(values[column.key])
                              // Steps start with one to fill in; other rows get theirs from the grid.
                              if (
                                editable &&
                                isSla &&
                                column.key === 'sla_steps' &&
                                !inside.length
                              )
                                inside.push(newStep())
                              setNested({
                                column,
                                rowId: id,
                                rows: inside.map(toNestedRow),
                                showErrors: false,
                              })
                            }}
                          />
                        </td>
                      ),
                    )}
                    {hasModifiedAt ? (
                      <td className={cn(cellClass, 'px-4 whitespace-nowrap')}>
                        {row
                          ? formatDatetime(row.modifiedAtUtc, 'datetime')
                          : ''}
                      </td>
                    ) : null}
                    {hasModifiedBy ? (
                      <td className={cn(cellClass, 'max-w-40 truncate px-4')}>
                        {row ? row.changedBy || row.modifiedByName || '-' : ''}
                      </td>
                    ) : null}
                    {hasRowActions ? (
                      <td
                        className={cn(
                          cellClass,
                          'sticky right-0 z-10 border-r-0 border-l bg-surface px-2 text-center group-hover/row:bg-gray-2',
                        )}
                      >
                        {isNew ? (
                          <IconButton
                            ariaLabel={t`Discard this row`}
                            color='gray'
                            disabled={isSaving}
                            icon='lucide:x'
                            size='sm'
                            variant='ghost'
                            onClick={() => discard(id)}
                          />
                        ) : canDelete ? (
                          <IconButton
                            ariaLabel={t`Delete entry`}
                            color='red'
                            icon='lucide:trash-2'
                            size='sm'
                            variant='ghost'
                            onClick={() => onDelete([id])}
                          />
                        ) : null}
                      </td>
                    ) : null}
                  </tr>
                </RowGroup>
              )
            })}
          </tbody>
        </table>
        {!items.length ? (
          <div className='sticky left-0 flex flex-col items-center px-4 py-10 text-center'>
            {isLoading ? (
              <Icon
                className='size-6 animate-spin text-primary-11'
                name='lucide:loader-circle'
              />
            ) : isNested ? (
              <p className='text-13 text-gray-11'>
                {needle ? t`No rows match your search` : t`No entries yet`}
              </p>
            ) : (
              <EmptyState
                icon={synced ? 'lucide:refresh-cw' : 'lucide:table-2'}
                primaryActionIcon='lucide:plus'
                primaryActionLabel={canAdd ? t`Add entry` : undefined}
                title={t`No entries yet`}
                description={
                  synced
                    ? t`Nothing came from the source yet. Click Sync now.`
                    : canAdd
                      ? t`Add a row by hand or import a file, then use this table in your forms.`
                      : t`Rows added to this table will show here.`
                }
                onPrimaryAction={() => addRow()}
              />
            )}
          </div>
        ) : null}
      </div>

      <Modal
        closeOnInteractOutside={false}
        opened={Boolean(nested)}
        width={1200}
        onClose={() => void finishNested()}
      >
        {nested ? (
          <div className='flex h-[80vh] flex-col'>
            <div className='flex shrink-0 items-center gap-2 border-b border-gray-4 px-5 py-3'>
              <h2 className='mr-auto truncate text-15 font-semibold text-gray-12'>
                {nested.column.label}
              </h2>
              <IconButton
                ariaLabel={t`Close`}
                color='gray'
                icon='lucide:x'
                size='sm'
                variant='ghost'
                onClick={() => void finishNested()}
              />
            </div>
            <div className='flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-5 pt-3 pb-5'>
              {canEditNested || !isSteps ? (
                <div className='flex shrink-0 items-center justify-end gap-2'>
                  <p className='mr-auto text-13 text-gray-11' role='status'>
                    {nestedNeedle
                      ? t`${matchCount} of ${rowCount} rows`
                      : t`Rows: ${rowCount}`}
                    {savingIds.includes(nested.rowId) ? (
                      <span className='ml-2 text-gray-9'>{t`Saving...`}</span>
                    ) : null}
                  </p>
                  {isSteps ? null : isSearching || nestedSearch ? (
                    <div className='w-64'>
                      <InputText
                        aria-label={t`Search rows`}
                        classNames={{ input: 'h-8 min-h-8' }}
                        leftSection={<Icon name='lucide:search' />}
                        placeholder={t`Search rows`}
                        value={nestedSearch}
                        autoFocus
                        clearable
                        onBlur={() => setIsSearching(false)}
                        onChange={setNestedSearch}
                      />
                    </div>
                  ) : (
                    <IconButton
                      ariaLabel={t`Search rows`}
                      color='gray'
                      icon='lucide:search'
                      tooltip={t`Search rows`}
                      variant='outline'
                      onClick={() => setIsSearching(true)}
                    />
                  )}
                  {!isSteps ? (
                    <IconButton
                      ariaLabel={t`Export`}
                      color='gray'
                      disabled={!nestedColumns.length}
                      icon='lucide:download'
                      tooltip={t`Export`}
                      variant='outline'
                      onClick={() =>
                        void exportRowsFile(
                          nestedColumns,
                          nested.rows.map((row) => row.values),
                          nested.column.label,
                        )
                      }
                    />
                  ) : null}
                  {!isSteps && canEditNested ? (
                    <>
                      <IconButton
                        ariaLabel={t`Import`}
                        color='gray'
                        disabled={!nestedColumns.length}
                        icon='lucide:upload'
                        tooltip={t`Import`}
                        variant='outline'
                        onClick={() => setIsImporting((open) => !open)}
                      />
                    </>
                  ) : null}
                  {canEditNested ? (
                    <IconButton
                      ariaLabel={isSteps ? t`Add step` : t`Add row`}
                      disabled={!isSteps && !nestedColumns.length}
                      icon='lucide:plus'
                      tooltip={isSteps ? t`Add step` : t`Add row`}
                      onClick={() => {
                        if (isSteps)
                          changeNested((all) => [
                            ...all,
                            toNestedRow(newStep()),
                          ])
                        else {
                          setNestedSearch('')
                          nestedRef.current?.addRow()
                        }
                      }}
                    />
                  ) : null}
                </div>
              ) : null}
              {nestedError ? (
                <Alert
                  className='shrink-0'
                  text={nestedError}
                  variant={isNestedIncomplete ? 'orange' : 'red'}
                />
              ) : null}
              {isImporting && canEditNested && !isSteps ? (
                <NestedImportStrip
                  columns={nestedColumns}
                  dropdownZIndex={ABOVE_MODAL}
                  name={nested.column.label}
                  rowCount={rowCount}
                  onClose={() => setIsImporting(false)}
                  onImport={(imported, mode, matchKey) => {
                    setNestedSearch('')
                    setIsImporting(false)
                    changeNested((all) =>
                      mergeRows(all, imported, mode, matchKey, toNestedRow),
                    )
                    const count = imported.length
                    showToast({
                      message: t`Rows imported: ${count}`,
                      variant: 'info',
                    })
                  }}
                />
              ) : null}
              {/* Keeps a few rows in sight when zoomed in; the popup scrolls instead. */}
              <div className='min-h-40 flex-1'>
                {isSteps && canEditNested ? (
                  <SlaStepsField
                    dropdownZIndex={ABOVE_MODAL}
                    showErrors={nested.showErrors}
                    rows={
                      nested.rows.map(
                        (row) => row.values,
                      ) as DataTableNestedRows
                    }
                    onChange={(next) =>
                      changeNested(() => next.map(toNestedRow))
                    }
                  />
                ) : (
                  <TableEntriesGrid
                    isLoading={false}
                    ref={nestedRef}
                    rows={nested.rows}
                    rowSize='default'
                    search={nestedSearch}
                    visibleColumns={nestedColumns.map(({ key }) => key)}
                    isNested
                    model={{
                      ...model,
                      columns: nestedColumns,
                      permissions: {
                        ...permissions,
                        canAdd: canEditNested && nestedColumns.length > 0,
                        canDelete: canEditNested,
                        canEdit: canEditNested,
                        canManage: canChangeColumns,
                      },
                    }}
                    onColumnsChange={(change) =>
                      changeColumns(nested.column.key, (all) =>
                        all.map((column) =>
                          column.key === nested.column.key
                            ? {
                                ...column,
                                columns: change(
                                  innerColumns(column, nested.rows),
                                ),
                              }
                            : column,
                        ),
                      )
                    }
                    onDelete={(ids) =>
                      changeNested((all) =>
                        all.filter((row) => !ids.includes(row.id)),
                      )
                    }
                    onRowAdded={(row, afterId) =>
                      changeNested((all) => {
                        const at = afterId
                          ? all.findIndex((item) => item.id === afterId)
                          : -1
                        const next = [...all]
                        next.splice(at < 0 ? next.length : at + 1, 0, row)
                        return next
                      })
                    }
                    onRowSaved={(row) =>
                      changeNested((all) =>
                        all.map((item) => (item.id === row.id ? row : item)),
                      )
                    }
                  />
                )}
              </div>
            </div>
          </div>
        ) : null}
      </Modal>

      <ConfirmDialog
        cancelLabel={t`Cancel`}
        confirmLabel={t`Yes, Remove`}
        description={t`Remove the column "${removingLabel}"? Its data in every row goes too, and forms that use it will stop finding it.`}
        isConfirming={isSavingColumns}
        opened={Boolean(removing)}
        title={t`Remove Column`}
        variant='danger'
        onCancel={() => setRemoving(null)}
        onConfirm={() => {
          if (!removing) return
          void changeColumns(removing.key, (all) =>
            all.filter((column) => column.key !== removing.key),
          ).then(() => setRemoving(null))
        }}
      />
    </div>
  )
}

/** A cell's text: one line ending in "…", all of it while the mouse is over the cell. */
function CellText({ text }: { text: string }) {
  const ref = useRef<HTMLSpanElement>(null)
  const [isOpen, setIsOpen] = useState(false)
  useEffect(() => {
    const cell = ref.current?.closest('td')
    if (!cell) return
    const open = () => {
      const line = ref.current
      if (line) setIsOpen(line.scrollWidth > line.clientWidth)
    }
    const close = () => setIsOpen(false)
    cell.addEventListener('mouseenter', open)
    cell.addEventListener('mouseleave', close)
    return () => {
      cell.removeEventListener('mouseenter', open)
      cell.removeEventListener('mouseleave', close)
    }
  }, [])
  return (
    <div
      className={cn(
        // Clicks go to the field underneath.
        'pointer-events-none absolute inset-x-0 top-0 flex min-h-full items-center px-4 peer-focus-within:hidden',
        isOpen && 'z-[5] bg-gray-2 py-2 shadow-sm',
      )}
    >
      <span
        ref={ref}
        className={cn(
          'min-w-0 leading-5',
          isOpen ? 'line-clamp-6 break-all whitespace-pre-wrap' : 'truncate',
        )}
      >
        {text}
      </span>
    </div>
  )
}

function EntryCell({
  autoFocus,
  column,
  editable,
  height,
  value,
  onChange,
  onKeyDown,
  onOpenRows,
}: {
  /** Takes the cursor when the popup opens. */
  autoFocus: boolean
  column: DataTableColumn
  editable: boolean
  height: string
  value: DataTableRowValue
  onChange: (value: DataTableRowValue) => void
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => void
  onOpenRows: () => void
}) {
  const { t } = useLingui()
  const { key, label, type } = column

  if (type === 'TABLE') {
    const count = toNestedRows(value).length
    if (!count && !editable) return <span className='px-4'>-</span>
    return (
      <div className={cn('flex w-52 items-center px-3', height)}>
        <button
          aria-label={t`Open ${label}`}
          className='inline-flex cursor-pointer items-center gap-1 rounded-full bg-primary-3 px-2.5 py-0.5 text-12 font-medium text-primary-11 transition-colors hover:bg-primary-4 active:bg-primary-5'
          data-cell={key}
          type='button'
          onClick={onOpenRows}
        >
          <Icon
            className='size-3.5'
            name={count ? 'lucide:table-2' : 'lucide:plus'}
          />
          {!count ? t`Add rows` : count === 1 ? t`1 row` : t`${count} rows`}
        </button>
      </div>
    )
  }

  if (!editable) {
    if (type === 'URL' && typeof value === 'string' && value)
      return (
        <a
          className='block w-52 truncate px-4 text-primary-11 hover:underline'
          href={value}
          rel='noreferrer'
          target='_blank'
        >
          {value}
        </a>
      )
    return (
      <div className={cn('group/cell relative min-w-52', height)}>
        <CellText text={displayValue(column, value)} />
      </div>
    )
  }

  if (type === 'BOOLEAN')
    return (
      <div className={cn('flex w-52 items-center px-4', height)}>
        <InputCheckbox
          aria-label={label}
          checked={value === true || value === 'true'}
          data-cell={key}
          onChange={onChange}
          onKeyDown={onKeyDown}
        />
      </div>
    )

  const text = inputValue(type, value)
  const input = (className?: string) => (
    <TableCellInput
      autoFocus={autoFocus}
      className={className}
      dataCell={key}
      label={label}
      type={type}
      value={text}
      onChange={onChange}
      onKeyDown={onKeyDown}
    />
  )
  if (
    type === 'NUMBER' ||
    type === 'CURRENCY' ||
    type === 'DATE' ||
    type === 'DATETIME'
  )
    return (
      <div className={cn('flex min-w-52 items-center', height)}>{input()}</div>
    )
  // Text is shown on one line; the field itself only shows while it is typed in.
  return (
    <div className={cn('group/cell relative min-w-52', height)}>
      {input(
        'peer absolute inset-0 opacity-0 focus-within:opacity-100 [&_textarea]:!min-h-11 [&_textarea]:!py-3 [&_textarea]:!leading-5',
      )}
      <CellText text={text} />
    </div>
  )
}

/** A column's name, changed in place. */
function HeadingInput({
  ariaLabel,
  disabled,
  value,
  onSave,
}: {
  ariaLabel: string
  disabled: boolean
  value: string
  onSave: (value: string) => Promise<boolean>
}) {
  const [text, setText] = useState<null | string>(null)
  return (
    <input
      aria-label={ariaLabel}
      className='h-8 min-w-0 flex-1 truncate rounded-md border border-transparent bg-transparent px-1 text-13 font-semibold text-gray-12 outline-none hover:border-gray-5 focus:border-primary-8 focus:bg-surface'
      disabled={disabled}
      maxLength={100}
      title={value}
      value={text ?? value}
      onBlur={() => {
        const next = text?.trim()
        if (!next || next === value) setText(null)
        else void onSave(next).then(() => setText(null))
      }}
      onChange={(event) => setText(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === 'Enter' && !event.nativeEvent.isComposing)
          event.currentTarget.blur()
        if (event.key === 'Escape') setText(null)
      }}
    />
  )
}

/** A row, with what stopped it from saving underneath. */
function RowGroup({
  children,
  colSpan,
  error,
}: {
  children: ReactNode
  colSpan: number
  error?: string
}) {
  return (
    <>
      {children}
      {error ? (
        <tr>
          <td
            className='border-b! border-gray-3 bg-red-2 px-4 py-1.5 text-12 text-red-11'
            colSpan={colSpan}
            role='alert'
          >
            <span className='sticky left-4'>{error}</span>
          </td>
        </tr>
      ) : null}
    </>
  )
}
