import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import type { Option } from '@/types/option'
import Icon from '@/components/base/icon/Icon'
import InputText from '@/components/base/inputs/InputText'
import Popover from '@/components/base/Popover'

interface Props {
  /** Label of the dashed add button, e.g. "+ Person or group". */
  addLabel: string
  groups: Option[]
  people: Option[]
  selectedGroups: string[]
  selectedPeople: string[]
  onChange: (next: { groups: string[]; people: string[] }) => void
}

/**
 * The design's chip picker: the chosen people and groups as removable chips, then a dashed "+ Person or group"
 * pill that opens a searchable list of both.
 */
export default function PeopleChipPicker({
  addLabel,
  groups,
  people,
  selectedGroups,
  selectedPeople,
  onChange,
}: Props) {
  const { t } = useLingui()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const chosen = [
    ...people
      .filter((o) => selectedPeople.includes(String(o.id)))
      .map((o) => ({ ...o, kind: 'person' as const })),
    ...groups
      .filter((o) => selectedGroups.includes(String(o.id)))
      .map((o) => ({ ...o, kind: 'group' as const })),
  ]
  const q = query.trim().toLowerCase()
  const matches = (o: Option) => !q || o.name.toLowerCase().includes(q)
  const freePeople = people.filter(
    (o) => !selectedPeople.includes(String(o.id)) && matches(o),
  )
  const freeGroups = groups.filter(
    (o) => !selectedGroups.includes(String(o.id)) && matches(o),
  )

  const remove = (id: string, kind: 'group' | 'person') =>
    onChange({
      groups:
        kind === 'group'
          ? selectedGroups.filter((g) => g !== id)
          : selectedGroups,
      people:
        kind === 'person'
          ? selectedPeople.filter((p) => p !== id)
          : selectedPeople,
    })
  const add = (id: string, kind: 'group' | 'person') => {
    onChange({
      groups: kind === 'group' ? [...selectedGroups, id] : selectedGroups,
      people: kind === 'person' ? [...selectedPeople, id] : selectedPeople,
    })
    setQuery('')
  }

  const list = (title: string, items: Option[], kind: 'group' | 'person') =>
    items.length ? (
      <div className='flex flex-col'>
        <span className='px-2 pt-2 pb-1 text-11 font-semibold tracking-wide text-gray-10 uppercase'>
          {title}
        </span>
        {items.slice(0, 50).map((o) => (
          <button
            className='flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-13 text-gray-12 transition-colors hover:bg-gray-2'
            key={`${kind}-${o.id}`}
            type='button'
            onClick={() => add(String(o.id), kind)}
          >
            <Icon
              className='size-3.5 shrink-0 text-gray-10'
              name={kind === 'group' ? 'lucide:users' : 'lucide:user'}
            />
            <span className='truncate'>{o.name}</span>
          </button>
        ))}
      </div>
    ) : null

  return (
    <div className='flex flex-wrap items-center gap-1.5'>
      {chosen.map((c) => (
        <span
          className='flex h-[30px] items-center gap-0.5 rounded-full bg-gray-2 pr-1 pl-2.5 text-12 font-medium text-gray-12'
          key={`${c.kind}-${c.id}`}
        >
          {c.name}
          <button
            aria-label={t`Remove ${c.name}`}
            className='flex size-6 items-center justify-center rounded-full text-gray-10 transition-colors hover:bg-gray-3 hover:text-gray-12'
            type='button'
            onClick={() => remove(String(c.id), c.kind)}
          >
            <Icon className='size-3.5' name='lucide:x' />
          </button>
        </span>
      ))}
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
            aria-label={t`Search people and groups`}
            placeholder={t`Search people and groups`}
            value={query}
            autoFocus
            onChange={setQuery}
          />
          <div className='max-h-64 overflow-y-auto'>
            {list(t`People`, freePeople, 'person')}
            {list(t`Groups`, freeGroups, 'group')}
            {!freePeople.length && !freeGroups.length ? (
              <p className='px-2 py-3 text-12 text-gray-10'>
                {t`Nobody else to add.`}
              </p>
            ) : null}
          </div>
        </div>
      </Popover>
    </div>
  )
}
