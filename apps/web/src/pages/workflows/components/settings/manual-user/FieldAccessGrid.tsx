import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import type { Option } from '@/types/option'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import InputCheckbox from '@/components/base/inputs/InputCheckbox'
import InputSegmentedControl from '@/components/base/inputs/InputSegmentedControl'
import InputText from '@/components/base/inputs/InputText'
import cn from '@/utils/cn'
import {
  type FieldAccess,
  personRuleCount,
  readFieldAccess,
  writeFieldAccess,
} from './fieldAccessRules'

interface Props {
  fieldOptions: Option[]
  nodeData: Record<string, unknown>
  /** Rules for specific people (the older editor), shown on request. */
  personRules: React.ReactNode
  updateNodeData: (key: string, value: unknown) => void
}

/**
 * "What can they see and change on the form?": one row per field, for
 * everyone who gets the task. Stored in the step's Security & Form Access
 * settings (see fieldAccessGrid.ts).
 */
export default function FieldAccessGrid({
  fieldOptions,
  nodeData,
  personRules,
  updateNodeData,
}: Props) {
  const { t } = useLingui()
  const fieldIds = fieldOptions.map((f) => String(f.id))
  const grid = readFieldAccess(nodeData, fieldIds)
  const people = personRuleCount(nodeData)
  const [showPeople, setShowPeople] = useState(people > 0)
  const [query, setQuery] = useState('')
  const q = query.trim().toLowerCase()
  const shown = q
    ? fieldOptions.filter((f) => String(f.name).toLowerCase().includes(q))
    : fieldOptions
  const shownIds = new Set(shown.map((f) => String(f.id)))

  const accessOptions: { id: FieldAccess; name: string }[] = [
    { id: 'view', name: t`View only` },
    { id: 'edit', name: t`Can edit` },
    { id: 'hide', name: t`Hidden` },
  ]

  const save = (next: typeof grid) => {
    const patch = writeFieldAccess(nodeData, next)
    Object.entries(patch).forEach(([key, value]) => updateNodeData(key, value))
  }
  const setRow = (id: string, row: Partial<(typeof grid)[string]>) =>
    save({ ...grid, [id]: { ...grid[id], ...row } })
  const setAll = (access: FieldAccess) =>
    save(
      Object.fromEntries(
        // While searching, "Set all" changes only the fields found.
        fieldIds.map((id) => [
          id,
          shownIds.has(id)
            ? { access, required: access === 'edit' && grid[id].required }
            : grid[id],
        ]),
      ),
    )

  if (!fieldIds.length)
    return (
      <p className='rounded-lg border border-dashed border-gray-4 p-3 text-12 text-gray-10'>
        {t`Pick the workflow's form in Workflow Settings to set field access.`}
      </p>
    )

  return (
    <div className='flex flex-col gap-3'>
      {/* As in the design: the search and the "set all" buttons share one row. */}
      <div className='flex flex-wrap items-center gap-2'>
        <InputText
          aria-label={t`Search fields`}
          className='min-w-[160px] flex-1 [&_input]:h-9 [&_input]:rounded-lg'
          placeholder={t`Search fields`}
          value={query}
          clearable
          leftSection={
            <Icon className='size-4 text-gray-9' name='lucide:search' />
          }
          onChange={setQuery}
        />
        <div className='flex shrink-0 items-center gap-1.5'>
          <span className='sr-only'>
            {q ? t`Set these ${shown.length} to:` : t`Set all to:`}
          </span>
          {accessOptions.map((o) => (
            <Button
              className='h-9 rounded-lg px-3 text-13'
              color='gray'
              key={o.id}
              size='sm'
              variant='outline'
              title={
                q
                  ? t`Set the ${shown.length} fields found to ${o.name}`
                  : t`Set every field to ${o.name}`
              }
              onClick={() => setAll(o.id)}
            >
              {o.name}
            </Button>
          ))}
        </div>
      </div>

      {/* Long forms scroll inside the table; the column titles stay on top. */}
      <div className='flex max-h-[420px] flex-col overflow-y-auto rounded-lg border border-gray-3'>
        <div className='sticky top-0 z-30 grid grid-cols-[minmax(0,1fr)_auto_64px] items-center gap-2 bg-gray-2 px-3 py-2 text-11 font-semibold tracking-wide text-gray-10 uppercase'>
          <span>{t`Field`}</span>
          <span>{t`Access`}</span>
          <span className='text-center'>{t`Required`}</span>
        </div>
        {shown.length === 0 && (
          <p className='border-t border-gray-3 px-3 py-4 text-center text-12 text-gray-10'>
            {t`No field matches "${query}".`}
          </p>
        )}
        {shown.map((f) => {
          const id = String(f.id)
          const row = grid[id]
          const name = f.name
          return (
            <div
              key={id}
              className={cn(
                'grid grid-cols-[minmax(0,1fr)_auto_64px] items-center gap-2 border-t border-gray-3 px-3 py-1.5 transition-colors hover:bg-gray-1',
                row.access === 'hide' && 'bg-gray-1',
              )}
            >
              <span
                title={name}
                className={cn(
                  'truncate text-13',
                  row.access === 'hide' ? 'text-gray-9' : 'text-gray-13',
                )}
              >
                {name}
              </span>
              <InputSegmentedControl
                className='w-[234px] [&_button]:whitespace-nowrap'
                options={accessOptions}
                value={
                  accessOptions.find((o) => o.id === row.access) ??
                  accessOptions[0]
                }
                onChange={(o) =>
                  setRow(id, {
                    access: o.id as FieldAccess,
                    required: o.id === 'hide' ? false : row.required,
                  })
                }
              />
              <span className='flex justify-center'>
                <InputCheckbox
                  aria-label={t`${name} is required`}
                  checked={row.required}
                  disabled={row.access === 'hide'}
                  onChange={(checked) =>
                    setRow(id, {
                      access: checked ? 'edit' : row.access,
                      required: checked,
                    })
                  }
                />
              </span>
            </div>
          )
        })}
      </div>
      <p className='text-12 text-gray-10'>
        {t`Ticking Required also makes the field editable. Required fields must be filled before they act.`}
      </p>

      <div className='flex flex-col gap-2'>
        <button
          aria-expanded={showPeople}
          className='flex items-center gap-1.5 self-start rounded-lg py-1 text-13 font-medium text-gray-11 transition-colors hover:text-primary-9 active:scale-[0.98]'
          type='button'
          onClick={() => setShowPeople((s) => !s)}
        >
          <Icon
            name='lucide:chevron-right'
            className={cn(
              'size-4 transition-transform duration-200',
              showPeople && 'rotate-90',
            )}
          />
          {people
            ? t`Rules for specific people (${people})`
            : t`Rules for specific people`}
        </button>
        {showPeople && (
          <div className='animate-in fade-in slide-in-from-top-1 flex flex-col gap-2 duration-200'>
            <p className='text-12 text-gray-10'>
              {t`A person with their own rule gets that rule instead of the grid above.`}
            </p>
            {personRules}
          </div>
        )}
      </div>
    </div>
  )
}
