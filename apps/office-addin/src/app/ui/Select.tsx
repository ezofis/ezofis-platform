import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react'

import { Icon } from './icons'
import { usePopover } from './popover'

export interface SelectOption {
  value: string
  label: string
}

interface Props {
  id: string
  value: string
  /** Plain values, or value + label pairs. */
  options: (string | SelectOption)[]
  onChange: (value: string) => void
  placeholder?: string
  disabled?: boolean
  /** Orange border of an empty required field (guide §4.2). */
  warn?: boolean
  /** A value that is not in the list may be typed in and used, as in V6's repository fields. */
  creatable?: boolean
  /** Show the search box; by default when there are more than 6 options or the field is creatable. */
  searchable?: boolean
}

/**
 * The EZOFIS dropdown, drawn like the V6 web app's `InputSelect` (components/base/inputs): a field that opens a list
 * with a search box (violet search icon block) and radio rows; "No data found" when nothing matches. Keyboard: ↑ ↓ to
 * move, Enter to choose, Escape to close.
 */
export function Select({ id, value, options, onChange, placeholder = 'Select…', disabled, warn, creatable, searchable }: Props) {
  const list = useMemo(() => options.map((o) => (typeof o === 'string' ? { value: o, label: o } : o)), [options])
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const [active, setActive] = useState(0)
  const close = useCallback(() => setOpen(false), [])
  const { root, pop, style } = usePopover(open, close)
  const button = useRef<HTMLButtonElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const listId = useId()

  // The current value stays choosable even when it is not one of the options (e.g. read by EZOFIS AI).
  const all = value && !list.some((o) => o.value === value) ? [{ value, label: value }, ...list] : list
  const typed = q.trim()
  const shown = all.filter((o) => o.label.toLowerCase().includes(typed.toLowerCase()))
  const canCreate = !!creatable && !!typed && !all.some((o) => o.label.toLowerCase() === typed.toLowerCase())
  const rows = canCreate ? [...shown, { value: typed, label: `Use “${typed}”`, create: true }] : shown
  const withSearch = searchable ?? (creatable || list.length > 6)
  const current = all.find((o) => o.value === value)

  useEffect(() => {
    if (!open) return
    setQ('')
    setActive(Math.max(0, all.findIndex((o) => o.value === value)))
    window.setTimeout(() => (withSearch ? search.current : pop.current?.querySelector<HTMLElement>('[aria-selected="true"]'))?.focus(), 0)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  function choose(v: string) {
    onChange(v)
    setOpen(false)
    button.current?.focus()
  }

  function onKey(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      // Close only the list, not the sheet around it.
      e.stopPropagation()
      setOpen(false)
      button.current?.focus()
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      setActive((a) => Math.min(rows.length - 1, Math.max(0, a + (e.key === 'ArrowDown' ? 1 : -1))))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      const row = rows[active]
      if (row) choose(row.value)
    } else if (e.key === 'Tab') {
      setOpen(false)
    }
  }

  useEffect(() => {
    pop.current?.querySelector(`[data-i="${active}"]`)?.scrollIntoView?.({ block: 'nearest' })
  }, [active, pop])

  return (
    <div className="sel" ref={root} onKeyDown={open ? onKey : undefined}>
      <button
        ref={button}
        id={id}
        type="button"
        className={`inp selbtn${warn ? ' warn' : ''}`}
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (!open && (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ')) {
            e.preventDefault()
            setOpen(true)
          }
        }}
      >
        <span className={current ? 'selv' : 'selv placeholder'}>{current?.label ?? placeholder}</span>
        <Icon name="chevD" size={16} />
      </button>
      {open && (
        <div ref={pop} className="pop" style={style}>
          {withSearch && (
            <div className="popsearch">
              <span className="psi">
                <Icon name="search" size={15} />
              </span>
              <input
                ref={search}
                aria-label="Search"
                placeholder={creatable ? 'Search or type a new value' : 'Search'}
                value={q}
                onChange={(e) => {
                  setQ(e.target.value)
                  setActive(0)
                }}
              />
            </div>
          )}
          <div className="popopts" role="listbox" id={listId}>
            {rows.length === 0 && <div className="popempty">No data found</div>}
            {rows.map((o, i) => {
              const selected = !('create' in o) && o.value === value
              return (
                <button
                  key={`${o.value}-${i}`}
                  type="button"
                  role="option"
                  data-i={i}
                  aria-selected={selected}
                  className={`popopt${i === active ? ' on' : ''}`}
                  onMouseEnter={() => setActive(i)}
                  onClick={() => choose(o.value)}
                >
                  {'create' in o ? (
                    <span className="radio add">
                      <Icon name="plus" size={12} stroke={2.4} />
                    </span>
                  ) : (
                    <span className={`radio${selected ? ' checked' : ''}`} />
                  )}
                  <span className="popl">{o.label}</span>
                </button>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}
