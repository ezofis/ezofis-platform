import { useLingui } from '@lingui/react/macro'
import { type KeyboardEvent, useEffect, useMemo, useState } from 'react'
import Icon from '@/components/base/icon/Icon'
import InputText from '@/components/base/inputs/InputText'
import cn from '@/utils/cn'
import { useRetentionValues } from './queries'

/**
 * Value box for a retention condition. While the user types it lists the distinct values already
 * stored in this folder for the chosen field (and the field's own options), filtered by the text.
 * Any value can still be used: when the typed text is not in the list it is offered as "Use …".
 */
export default function ConditionValueInput({
  className,
  field,
  placeholder,
  repositoryId,
  value,
  onChange,
}: {
  className?: string
  field: string
  placeholder?: string
  repositoryId: string
  value: string
  onChange: (value: string) => void
}) {
  const { t } = useLingui()
  const [open, setOpen] = useState(false)
  const [highlight, setHighlight] = useState(0)
  const [term, setTerm] = useState(value)

  // Ask the server only after a short pause in typing.
  useEffect(() => {
    const timer = window.setTimeout(() => setTerm(value), 250)
    return () => window.clearTimeout(timer)
  }, [value])

  const values = useRetentionValues(repositoryId, field, term, open)
  const typed = value.trim()

  const items = useMemo(() => {
    const list = (values.data ?? []).map((v) => ({ custom: false, value: v }))
    const known = list.some(
      (i) => i.value.toLowerCase() === typed.toLowerCase(),
    )
    return typed && !known ? [{ custom: true, value: typed }, ...list] : list
  }, [values.data, typed])

  useEffect(() => setHighlight(0), [items.length, typed])

  const customLabel = (raw: string) => {
    const shown = raw.length > 40 ? `${raw.slice(0, 40)}…` : raw
    return t`Use "${shown}"`
  }

  const choose = (next: string) => {
    onChange(next)
    setOpen(false)
  }

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      setOpen(true)
      return
    }
    if (!open || items.length === 0) return
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setHighlight((h) => (h + 1) % items.length)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setHighlight((h) => (h - 1 + items.length) % items.length)
    } else if (e.key === 'Enter') {
      e.preventDefault()
      choose(items[highlight]?.value ?? typed)
    } else if (e.key === 'Escape') {
      setOpen(false)
    }
  }

  return (
    <div
      className={cn('relative', className)}
      onBlur={() => setOpen(false)}
      onFocus={() => setOpen(true)}
    >
      <InputText
        autoComplete='off'
        loading={open && values.isFetching && !values.data}
        placeholder={placeholder ?? t`Type or pick a value...`}
        value={value}
        onChange={(v) => {
          onChange(v)
          setOpen(true)
        }}
        onKeyDown={onKeyDown}
      />
      {open && (items.length > 0 || !values.isFetching) && (
        <div
          className='absolute right-0 left-0 z-40 mt-1 max-h-56 min-w-[200px] overflow-y-auto rounded-lg border border-gray-3 bg-surface-raised p-1 shadow-md'
          role='listbox'
        >
          {items.map((item, index) => (
            <button
              aria-selected={index === highlight}
              key={`${item.custom ? 'custom' : 'value'}-${item.value}`}
              role='option'
              type='button'
              className={cn(
                'flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-gray-12 transition hover:bg-gray-2 active:bg-gray-3',
                index === highlight && 'bg-primary-2 text-primary-11',
              )}
              // mousedown, so the choice lands before the input's blur closes the list
              onMouseDown={(e) => {
                e.preventDefault()
                choose(item.value)
              }}
              onMouseEnter={() => setHighlight(index)}
            >
              <Icon
                name={item.custom ? 'tabler:plus' : 'tabler:list-search'}
                className={cn(
                  'size-3.5 shrink-0',
                  item.custom ? 'text-primary-9' : 'text-gray-9',
                )}
              />
              <span className='truncate'>
                {item.custom ? customLabel(item.value) : item.value}
              </span>
            </button>
          ))}
          {items.length === 0 && (
            <div className='px-2.5 py-2 text-xs text-gray-10'>
              {t`No values in this folder yet. Type one to use it.`}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
