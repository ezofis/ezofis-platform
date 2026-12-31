import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import type { Option } from '@/types/option'
import Icon from '@/components/base/icon/Icon'
import InputText from '@/components/base/inputs/InputText'
import Popover from '@/components/base/Popover'

interface Props {
  /** Label of the dashed add button, e.g. "+ Add person". */
  addLabel: string
  /** Icon shown next to each choice in the list. */
  icon: string
  /** `detail` (a person's email) is shown with the name and searched too. It is never stored in the step. */
  options: (Option & { detail?: string })[]
  value: Option[]
  /** Offers an "All users" choice, shown as one chip in place of the people. */
  allLabel?: string
  /** "All users" is picked. */
  allSelected?: boolean
  onAllChange?: (selected: boolean) => void
  onChange: (value: Option[]) => void
}

/**
 * The design's chips for one list (people or groups): each chosen item as a removable chip, then a dashed add pill
 * that opens a searchable list of the rest.
 */
export default function OptionChipPicker({
  addLabel,
  allLabel,
  allSelected = false,
  icon,
  options,
  value,
  onAllChange,
  onChange,
}: Props) {
  const { t } = useLingui()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const chosenIds = new Set(value.map((o) => String(o.id)))
  const q = query.trim().toLowerCase()
  const free = options.filter(
    (o) =>
      !chosenIds.has(String(o.id)) &&
      (!q || `${o.name} ${o.detail ?? ''}`.toLowerCase().includes(q)),
  )

  // Two people with the same name: their chips carry the email too.
  const chipDetail = (chosen: Option) => {
    const match = options.find((o) => String(o.id) === String(chosen.id))
    const sameName = options.filter((o) => o.name === chosen.name).length > 1
    return sameName ? match?.detail : undefined
  }

  return (
    <div className='flex flex-wrap items-center gap-1.5'>
      {allSelected && (
        <span className='flex h-[30px] items-center gap-0.5 rounded-full bg-gray-2 pr-1 pl-2.5 text-12 font-medium text-gray-12'>
          {allLabel}
          <button
            aria-label={t`Remove ${allLabel}`}
            className='flex size-6 items-center justify-center rounded-full text-gray-10 transition-colors hover:bg-gray-3 hover:text-gray-12'
            type='button'
            onClick={() => onAllChange?.(false)}
          >
            <Icon className='size-3.5' name='lucide:x' />
          </button>
        </span>
      )}
      {(allSelected ? [] : value).map((o) => (
        <span
          className='flex h-[30px] items-center gap-0.5 rounded-full bg-gray-2 pr-1 pl-2.5 text-12 font-medium text-gray-12'
          key={String(o.id)}
        >
          {o.name}
          {chipDetail(o) ? (
            <span className='ml-1 font-normal text-gray-10'>
              {chipDetail(o)}
            </span>
          ) : null}
          <button
            aria-label={t`Remove ${o.name}`}
            className='flex size-6 items-center justify-center rounded-full text-gray-10 transition-colors hover:bg-gray-3 hover:text-gray-12'
            type='button'
            onClick={() =>
              onChange(value.filter((v) => String(v.id) !== String(o.id)))
            }
          >
            <Icon className='size-3.5' name='lucide:x' />
          </button>
        </span>
      ))}
      {!allSelected && (
        <Popover
          opened={open}
          position='bottom-start'
          width={280}
          target={
            <button
              aria-expanded={open}
              className='flex h-8 items-center gap-1 rounded-full border border-dashed border-gray-6 bg-surface px-3 text-12 font-semibold text-wf-brand transition-colors hover:border-primary-7 hover:bg-primary-1'
              type='button'
              onClick={() => setOpen((o) => !o)}
            >
              {addLabel}
              <Icon className='size-3.5' name='lucide:chevron-down' />
            </button>
          }
          onChange={setOpen}
        >
          <div className='flex flex-col gap-1 p-2'>
            <InputText
              aria-label={t`Search`}
              placeholder={t`Search`}
              value={query}
              autoFocus
              onChange={setQuery}
            />
            <div className='max-h-64 overflow-y-auto'>
              {allLabel && !q && (
                <button
                  className='flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-13 font-semibold text-gray-13 transition-colors hover:bg-gray-2'
                  type='button'
                  onClick={() => {
                    onAllChange?.(true)
                    setOpen(false)
                  }}
                >
                  <Icon
                    className='size-3.5 shrink-0 text-gray-10'
                    name='lucide:users'
                  />
                  {allLabel}
                </button>
              )}
              {free.slice(0, 50).map((o) => (
                <button
                  className='flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-13 text-gray-12 transition-colors hover:bg-gray-2'
                  key={String(o.id)}
                  type='button'
                  onClick={() => {
                    onChange([...value, { id: o.id, name: o.name }])
                    setQuery('')
                  }}
                >
                  <Icon
                    className='size-3.5 shrink-0 text-gray-10'
                    name={icon}
                  />
                  <span className='flex min-w-0 flex-col'>
                    <span className='truncate'>{o.name}</span>
                    {o.detail ? (
                      <span className='truncate text-12 text-gray-10'>
                        {o.detail}
                      </span>
                    ) : null}
                  </span>
                </button>
              ))}
              {!free.length && (
                <p className='px-2 py-3 text-12 text-gray-10'>
                  {q ? t`No matches.` : t`Everyone is already added.`}
                </p>
              )}
            </div>
          </div>
        </Popover>
      )}
    </div>
  )
}
