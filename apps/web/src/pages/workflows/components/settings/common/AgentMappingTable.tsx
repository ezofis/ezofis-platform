import { useLingui } from '@lingui/react/macro'
import type { FormSchema } from '@/api/v6/agentMappingEditor'
import IconButton from '@/components/base/button/IconButton'
import InputCheckbox from '@/components/base/inputs/InputCheckbox'
import InputSelect from '@/components/base/inputs/InputSelect'
import type {
  AgentMappingColumn,
  AgentMappingEntry,
} from '../../../utils/agentNode'
import {
  checkEntry,
  matchColumns,
  type OutputField,
  outputTitle,
  prettyPath,
} from '../../../utils/agentMapping'

interface Props {
  form: FormSchema
  mapping: AgentMappingEntry[]
  outputs: OutputField[]
  protectedFields: string[]
  skipCalculated: boolean
  onChange: (mapping: AgentMappingEntry[]) => void
  onProtectedChange: (ids: string[]) => void
}

/** Output field -> form field rows, with the table columns of a table row underneath it. */
export default function AgentMappingTable({
  form,
  mapping,
  outputs,
  protectedFields,
  skipCalculated,
  onChange,
  onProtectedChange,
}: Props) {
  const { t } = useLingui()
  const patch = (i: number, next: AgentMappingEntry) =>
    onChange(mapping.map((m, j) => (j === i ? next : m)))

  if (mapping.length === 0) {
    return (
      <p className='text-12 text-gray-9 italic' data-testid='mapping-empty'>
        {t`Nothing is written to the form yet. Use "Match all by name" or add a row.`}
      </p>
    )
  }

  const outputOptions = outputs.map((o) => ({
    id: o.path,
    name: outputTitle(o),
  }))

  return (
    <div className='space-y-2'>
      {mapping.map((entry, i) => {
        const output = outputs.find((o) => o.path === entry.path)
        const isTable = output
          ? output.kind === 'table'
          : entry.kind === 'table'
        const control = form.fields.find(
          (f) => f.controlJsonId === entry.controlJsonId,
        )
        const controlOptions = form.fields
          .filter((f) => (f.kind === 'table') === isTable)
          .map((f) => ({
            id: f.controlJsonId,
            name: `${f.label}${f.computed ? ` (${t`calculated`})` : ''}${f.required ? ' *' : ''}`,
          }))
        const issues = checkEntry(
          entry,
          i,
          mapping,
          outputs,
          form,
          skipCalculated,
        )
        const rowIssues = issues.filter((x) => x.column === undefined)
        const isProtected = protectedFields.includes(entry.controlJsonId)
        return (
          <div
            className='space-y-2 rounded-xl border border-gray-4 bg-surface p-2.5'
            data-testid={`mapping-row-${entry.path || i}`}
            key={`${entry.path}-${i}`}
          >
            <div className='grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-center gap-2'>
              <InputSelect
                options={outputOptions}
                placeholder={t`What the agent gives`}
                rightSectionIcon='lucide:chevrons-up-down'
                searchable
                value={
                  entry.path
                    ? (outputOptions.find((o) => o.id === entry.path) ?? {
                        id: entry.path,
                        name: prettyPath(entry.path),
                      })
                    : null
                }
                onChange={(val) => {
                  const path = String(val?.id ?? '')
                  const picked = outputs.find((o) => o.path === path)
                  const tableNow = picked?.kind === 'table'
                  patch(i, {
                    ...entry,
                    columns: tableNow ? entry.columns : undefined,
                    // A different kind of output cannot keep the old form field.
                    controlJsonId:
                      picked && (control?.kind === 'table') !== tableNow
                        ? ''
                        : entry.controlJsonId,
                    kind: tableNow ? 'table' : 'field',
                    path,
                  })
                }}
              />
              <InputSelect
                options={controlOptions}
                placeholder={t`Form field to fill`}
                rightSectionIcon='lucide:chevrons-up-down'
                searchable
                value={
                  entry.controlJsonId
                    ? (controlOptions.find(
                        (o) => o.id === entry.controlJsonId,
                      ) ?? {
                        id: entry.controlJsonId,
                        name: t`Not on the form`,
                      })
                    : null
                }
                onChange={(val) => {
                  const id = String(val?.id ?? '')
                  const picked = form.fields.find((f) => f.controlJsonId === id)
                  patch(i, {
                    ...entry,
                    columns:
                      picked && output
                        ? matchColumns(output, picked)
                        : entry.columns,
                    controlJsonId: id,
                  })
                }}
              />
              <IconButton
                ariaLabel={t`Remove row`}
                color='gray'
                icon='lucide:x'
                size='xs'
                type='button'
                variant='ghost'
                onClick={() => onChange(mapping.filter((_, j) => j !== i))}
              />
            </div>

            <div className='flex flex-wrap items-center gap-x-4 gap-y-1 text-11 text-gray-10'>
              <span>{isTable ? t`Table` : t`Value`}</span>
              {control?.required ? (
                <span className='text-gray-12'>{t`Required on the form`}</span>
              ) : null}
              {!isTable && entry.controlJsonId ? (
                <InputCheckbox
                  checked={isProtected}
                  label={t`Keep what is already there (protected)`}
                  onChange={(checked) =>
                    onProtectedChange(
                      checked
                        ? [...protectedFields, entry.controlJsonId]
                        : protectedFields.filter(
                            (x) => x !== entry.controlJsonId,
                          ),
                    )
                  }
                />
              ) : null}
            </div>

            {isTable && output && control ? (
              <ColumnRows
                control={control}
                entry={entry}
                issues={issues}
                output={output}
                onChange={(columns) => patch(i, { ...entry, columns })}
              />
            ) : null}

            {rowIssues.map((x, k) => (
              <p
                key={k}
                className={
                  x.severity === 'error'
                    ? 'text-11 text-red-10'
                    : 'text-11 text-orange-11'
                }
              >
                {x.message}
              </p>
            ))}
          </div>
        )
      })}
    </div>
  )
}

function ColumnRows({
  control,
  entry,
  issues,
  output,
  onChange,
}: {
  control: FormSchema['fields'][number]
  entry: AgentMappingEntry
  issues: ReturnType<typeof checkEntry>
  output: OutputField
  onChange: (columns: AgentMappingColumn[]) => void
}) {
  const { t } = useLingui()
  const columns = entry.columns || []
  const outCols = (output.columns || []).map((c) => ({
    id: c.path,
    name: c.label,
  }))
  const formCols = (control.columns || []).map((c) => ({
    id: c.columnJsonId,
    name: `${c.label}${c.computed ? ` (${t`calculated`})` : ''}`,
  }))
  const set = (i: number, next: AgentMappingColumn) =>
    onChange(columns.map((c, j) => (j === i ? next : c)))
  return (
    <div className='space-y-1.5 border-l-2 border-gray-4 pl-3'>
      {columns.map((col, ci) => (
        <div key={ci}>
          <div className='grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-center gap-2'>
            <InputSelect
              options={outCols}
              placeholder={t`Agent column`}
              rightSectionIcon='lucide:chevrons-up-down'
              value={
                outCols.find((o) => o.id === col.path) ??
                (col.path ? { id: col.path, name: prettyPath(col.path) } : null)
              }
              onChange={(v) => set(ci, { ...col, path: String(v?.id ?? '') })}
            />
            <InputSelect
              options={formCols}
              placeholder={t`Table column`}
              rightSectionIcon='lucide:chevrons-up-down'
              value={
                col.columnJsonId
                  ? (formCols.find((o) => o.id === col.columnJsonId) ?? {
                      id: col.columnJsonId,
                      name: t`Not in the table`,
                    })
                  : null
              }
              onChange={(v) =>
                set(ci, { ...col, columnJsonId: String(v?.id ?? '') })
              }
            />
            <IconButton
              ariaLabel={t`Remove column`}
              color='gray'
              icon='lucide:x'
              size='xs'
              type='button'
              variant='ghost'
              onClick={() => onChange(columns.filter((_, j) => j !== ci))}
            />
          </div>
          {issues
            .filter((x) => x.column === ci)
            .map((x, k) => (
              <p
                key={k}
                className={
                  x.severity === 'error'
                    ? 'text-11 text-red-10'
                    : 'text-11 text-orange-11'
                }
              >
                {x.message}
              </p>
            ))}
        </div>
      ))}
      <div className='flex gap-3'>
        <button
          className='text-12 font-medium text-primary-10 hover:underline'
          type='button'
          onClick={() => onChange([...columns, { columnJsonId: '', path: '' }])}
        >
          {t`+ Add column`}
        </button>
        <button
          className='text-12 font-medium text-primary-10 hover:underline'
          type='button'
          onClick={() =>
            onChange([...columns, ...matchColumns(output, control, columns)])
          }
        >
          {t`Match columns by name`}
        </button>
      </div>
    </div>
  )
}
