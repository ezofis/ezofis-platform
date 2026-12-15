import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react'

import { MONTHS, WEEKDAYS, displayDate, fromIso, monthGrid, parseTyped, toIso } from './dates'
import { Icon } from './icons'
import { usePopover } from './popover'

interface Props {
  id: string
  /** yyyy-MM-dd, or '' for none. */
  value: string
  onChange: (value: string) => void
  disabled?: boolean
  warn?: boolean
  placeholder?: string
}

/**
 * The EZOFIS date field, drawn like the V6 web app's `InputDate`: type DD-MM-YYYY or pick from a calendar (Sunday
 * first; today tinted, the chosen day violet), with Clear and Today. Click the month to pick a month and year.
 */
export function DatePicker({ id, value, onChange, disabled, warn, placeholder = 'DD-MM-YYYY' }: Props) {
  const [open, setOpen] = useState(false)
  const [text, setText] = useState(displayDate(value))
  const [view, setView] = useState(() => monthOf(value))
  const [months, setMonths] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  const { root, pop, style } = usePopover(open, close, 280)
  const input = useRef<HTMLInputElement>(null)
  const today = toIso(new Date())

  // Follow changes from outside (EZOFIS AI, a quick pick), unless the person is typing.
  useEffect(() => {
    if (document.activeElement !== input.current) setText(displayDate(value))
  }, [value])

  useEffect(() => {
    if (open) {
      setView(monthOf(value))
      setMonths(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  function pick(iso: string) {
    onChange(iso)
    setText(displayDate(iso))
    setOpen(false)
    input.current?.focus()
  }

  /** Typed text: a real date is used, empty clears, anything else goes back to the last good value. */
  function commit() {
    if (!text.trim()) {
      if (value) onChange('')
      return
    }
    const iso = parseTyped(text)
    if (iso) {
      if (iso !== value) onChange(iso)
      setText(displayDate(iso))
    } else {
      setText(displayDate(value))
    }
  }

  function onKey(e: KeyboardEvent) {
    if (e.key === 'Escape' && open) {
      e.stopPropagation()
      setOpen(false)
    } else if (e.key === 'Enter') {
      e.preventDefault()
      commit()
      setOpen(false)
    } else if (e.key === 'ArrowDown' && !open) {
      e.preventDefault()
      setOpen(true)
    }
  }

  const step = (n: number) => setView((v) => (months ? { year: v.year + n, month: v.month } : shift(v, n)))

  return (
    <div className="sel" ref={root} onKeyDown={onKey}>
      <div className={`inp datein${warn ? ' warn' : ''}${disabled ? ' off' : ''}`}>
        <input
          ref={input}
          id={id}
          inputMode="numeric"
          autoComplete="off"
          placeholder={placeholder}
          value={text}
          disabled={disabled}
          onChange={(e) => setText(e.target.value)}
          onBlur={commit}
          onClick={() => setOpen(true)}
        />
        <button type="button" className="calbtn" aria-label="Open calendar" title="Open calendar" disabled={disabled} onClick={() => setOpen((o) => !o)}>
          <Icon name="cal" size={16} />
        </button>
      </div>
      {open && (
        <div ref={pop} className="pop cal" style={style} role="dialog" aria-label="Choose a date">
          <div className="calhead">
            <button type="button" className="calnav" aria-label={months ? 'Previous year' : 'Previous month'} title={months ? 'Previous year' : 'Previous month'} onClick={() => step(-1)}>
              <Icon name="back" size={16} />
            </button>
            <button type="button" className="callevel" onClick={() => setMonths((m) => !m)}>
              {months ? view.year : `${MONTHS[view.month]} ${view.year}`}
            </button>
            <button type="button" className="calnav" aria-label={months ? 'Next year' : 'Next month'} title={months ? 'Next year' : 'Next month'} onClick={() => step(1)}>
              <Icon name="chev" size={16} />
            </button>
          </div>
          {months ? (
            <div className="calmonths">
              {MONTHS.map((m, i) => (
                <button
                  key={m}
                  type="button"
                  className={`calm${i === view.month ? ' sel' : ''}`}
                  onClick={() => {
                    setView((v) => ({ ...v, month: i }))
                    setMonths(false)
                  }}
                >
                  {m.slice(0, 3)}
                </button>
              ))}
            </div>
          ) : (
            <div className="calgrid" role="grid">
              {WEEKDAYS.map((d) => (
                <span key={d} className="calwd" aria-hidden="true">
                  {d}
                </span>
              ))}
              {monthGrid(view.year, view.month).map((d) => (
                <button
                  key={d.iso}
                  type="button"
                  className={`calday${d.outside ? ' out' : ''}${d.iso === today ? ' today' : ''}${d.iso === value ? ' sel' : ''}`}
                  aria-label={displayDate(d.iso)}
                  aria-pressed={d.iso === value}
                  onClick={() => pick(d.iso)}
                >
                  {d.day}
                </button>
              ))}
            </div>
          )}
          <div className="calfoot">
            <button
              type="button"
              className="clr"
              onClick={() => {
                onChange('')
                setText('')
                setOpen(false)
              }}
            >
              Clear
            </button>
            <button type="button" className="clr" onClick={() => pick(today)}>
              Today
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

function monthOf(iso: string): { year: number; month: number } {
  const d = fromIso(iso) ?? new Date()
  return { year: d.getFullYear(), month: d.getMonth() }
}

function shift(v: { year: number; month: number }, n: number) {
  const d = new Date(v.year, v.month + n, 1)
  return { year: d.getFullYear(), month: d.getMonth() }
}
