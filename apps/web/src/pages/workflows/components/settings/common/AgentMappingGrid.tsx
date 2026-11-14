import { useLingui } from '@lingui/react/macro'
import type { AgentOutputProperty } from '@/api/v6/agentBuilder'
import type {
  AgentMappingEntry,
  FormControl,
} from '@/pages/workflows/utils/agentNode'
import IconButton from '@/components/base/button/IconButton'
import InputSelect from '@/components/base/inputs/InputSelect'

interface Props {
  controls: FormControl[]
  mapping: AgentMappingEntry[]
  properties: AgentOutputProperty[]
  onChange: (mapping: AgentMappingEntry[]) => void
}

/** Agent output -> form control grid, with a column mapping per table. */
export default function AgentMappingGrid({
  controls,
  mapping,
  properties,
  onChange,
}: Props) {
  const { t } = useLingui()
  const patch = (index: number, next: AgentMappingEntry) =>
    onChange(mapping.map((m, i) => (i === index ? next : m)))
  const remove = (index: number) =>
    onChange(mapping.filter((_, i) => i !== index))

  const propOptions = properties
    .filter((p) => p.kind !== 'object')
    .map((p) => ({ id: p.path, name: p.label }))

  if (mapping.length === 0) {
    return (
      <p className='text-12 text-gray-9 italic' data-testid='mapping-empty'>
        {t`No output is written to the form yet.`}
      </p>
    )
  }

  return (
    <div className='space-y-2.5'>
      {mapping.map((entry, index) => {
        const prop = properties.find((p) => p.path === entry.path)
        const isTable = prop ? prop.kind === 'array' : entry.kind === 'table'
        const kindControls = controls.filter(
          (c) => Boolean(c.table) === isTable && !c.calculated,
        )
        const control = controls.find((c) => c.id === entry.controlJsonId)
        const controlOptions = kindControls.map((c) => ({
          id: c.id,
          name: c.label,
        }))
        const controlValue = entry.controlJsonId
          ? (controlOptions.find((o) => o.id === entry.controlJsonId) ?? {
              id: entry.controlJsonId,
              name: t`Missing control`,
            })
          : null
        return (
          <div
            className='space-y-2 rounded-xl border border-gray-4 bg-surface p-2.5'
            data-testid={`mapping-row-${entry.path}`}
            key={`${entry.path}-${index}`}
          >
            <div className='grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-center gap-2'>
              <InputSelect
                options={propOptions}
                placeholder={t`Agent output`}
                rightSectionIcon='lucide:chevrons-up-down'
                searchable
                value={
                  entry.path
                    ? (propOptions.find((o) => o.id === entry.path) ?? {
                        id: entry.path,
                        name: entry.path,
                      })
                    : null
                }
                onChange={(val) => {
                  if (!val) return
                  const nextProp = properties.find((p) => p.path === val.id)
                  const kind = nextProp?.kind === 'array' ? 'table' : 'field'
                  patch(index, {
                    controlJsonId:
                      kind === entry.kind ? entry.controlJsonId : '',
                    kind,
                    path: String(val.id),
                    ...(kind === 'table' ? { columns: [] } : {}),
                  })
                }}
              />
              <InputSelect
                options={controlOptions}
                placeholder={isTable ? t`Form table` : t`Form field`}
                rightSectionIcon='lucide:chevrons-up-down'
                value={controlValue}
                searchable
                onChange={(val) =>
                  patch(index, {
                    ...entry,
                    columns: entry.kind === 'table' ? [] : undefined,
                    controlJsonId: val ? String(val.id) : '',
                  })
                }
              />
              <IconButton
                ariaLabel={t`Remove mapping`}
                color='gray'
                icon='lucide:trash-2'
                size='xs'
                type='button'
                variant='ghost'
                onClick={() => remove(index)}
              />
            </div>

            {entry.kind === 'table' && control?.columns ? (
              <TableColumns
                control={control}
                entry={entry}
                prop={prop}
                onChange={(next) => patch(index, next)}
              />
            ) : null}
          </div>
        )
      })}
    </div>
  )
}

function TableColumns({
  control,
  entry,
  prop,
  onChange,
}: {
  control: FormControl
  entry: AgentMappingEntry
  prop?: AgentOutputProperty
  onChange: (entry: AgentMappingEntry) => void
}) {
  const { t } = useLingui()
  const columns = entry.columns || []
  const colOptions = (control.columns || []).map((c) => ({
    id: c.id,
    name: c.label,
  }))
  const keyOptions = (prop?.columns || []).map((c) => ({
    id: c.path,
    name: c.label,
  }))
  return (
    <div className='space-y-1.5 border-l-2 border-gray-4 pl-2.5'>
      {columns.map((col, i) => (
        <div
          className='grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-center gap-2'
          data-testid={`mapping-col-${col.path}`}
          key={`${col.path}-${i}`}
        >
          <InputSelect
            options={keyOptions}
            placeholder={t`Item key`}
            rightSectionIcon='lucide:chevrons-up-down'
            value={
              col.path
                ? (keyOptions.find((o) => o.id === col.path) ?? {
                    id: col.path,
                    name: col.path,
                  })
                : null
            }
            onChange={(val) =>
              onChange({
                ...entry,
                columns: columns.map((c, j) =>
                  j === i ? { ...c, path: val ? String(val.id) : '' } : c,
                ),
              })
            }
          />
          <InputSelect
            options={colOptions}
            placeholder={t`Table column`}
            rightSectionIcon='lucide:chevrons-up-down'
            value={
              col.columnJsonId
                ? (colOptions.find((o) => o.id === col.columnJsonId) ?? {
                    id: col.columnJsonId,
                    name: t`Missing column`,
                  })
                : null
            }
            onChange={(val) =>
              onChange({
                ...entry,
                columns: columns.map((c, j) =>
                  j === i
                    ? { ...c, columnJsonId: val ? String(val.id) : '' }
                    : c,
                ),
              })
            }
          />
          <IconButton
            ariaLabel={t`Remove column`}
            color='gray'
            icon='lucide:x'
            size='xs'
            type='button'
            variant='ghost'
            onClick={() =>
              onChange({ ...entry, columns: columns.filter((_, j) => j !== i) })
            }
          />
        </div>
      ))}
      <button
        className='text-12 font-medium text-primary-10 hover:underline'
        type='button'
        onClick={() =>
          onChange({
            ...entry,
            columns: [...columns, { columnJsonId: '', path: '' }],
          })
        }
      >
        {t`+ Add column`}
      </button>
    </div>
  )
}
