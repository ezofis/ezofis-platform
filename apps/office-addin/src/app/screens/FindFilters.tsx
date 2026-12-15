import { useCallback, useEffect, useState, type KeyboardEvent, type ReactNode } from 'react'

import { getFacets, type FacetValue, type FilterField } from '../api/items'
import type { RepositorySummary } from '../api/repositories'
import { DatePicker } from '../ui/DatePicker'
import { Icon } from '../ui/icons'
import { usePopover } from '../ui/popover'
import { DATE_PRESETS, DOC_DATE, fieldKind, isActive, pillValue, presetRange, splitFields, type FilterState, type Range } from './filterState'
import { usePaged } from '../ui/Pager'

// The filter bar of Find, drawn like the V6 web app's (CustomFilter): one row of pills that scrolls sideways, each
// opening its menu as a dropdown inside the pane; More filters for the rest; Reset when any filter is set.

const MENU_WIDTH = 300
const ALL = '__all'

interface Props {
  repos: RepositorySummary[]
  /** A repository id, or `__all`. */
  repoId: string
  onRepo: (id: string) => void
  /** The chosen repository's filter fields (none while searching all repositories). */
  fields: FilterField[]
  state: FilterState
  onChange: (state: FilterState) => void
}

type Open = { kind: 'repo' } | { kind: 'field'; field: FilterField } | { kind: 'more' } | null

export function FilterBar({ repos, repoId, onRepo, fields, state, onChange }: Props) {
  const [open, setOpen] = useState<Open>(null)
  const { pills, more } = splitFields(fields, state)
  const repo = repos.find((r) => r.id === repoId)
  const anyFilter = Object.values(state.values).some((v) => v.length) || Object.keys(state.ranges).length > 0

  const setValues = (field: FilterField, values: string[]) => {
    const next = { ...state.values }
    if (values.length) next[field.name] = values
    else delete next[field.name]
    onChange({ ...state, values: next })
  }
  const setRange = (field: FilterField, range: Range | null) => {
    const next = { ...state.ranges }
    if (range && (range.from || range.to)) next[field.name] = range
    else delete next[field.name]
    onChange({ ...state, ranges: next })
  }
  const clear = (field: FilterField) => (fieldKind(field) === 'list' ? setValues(field, []) : setRange(field, null))

  const menuFor = (field: FilterField, back?: () => void): ReactNode => {
    const close = () => setOpen(null)
    if (fieldKind(field) === 'list') {
      return (
        <CategoryMenu
          repositoryId={repoId}
          field={field}
          current={state.values[field.name] ?? []}
          onBack={back}
          onApply={(v) => {
            setValues(field, v)
            close()
          }}
        />
      )
    }
    return (
      <RangeMenu
        kind={fieldKind(field) === 'date' ? 'date' : 'number'}
        label={field.name}
        current={state.ranges[field.name] ?? null}
        onBack={back}
        onApply={(r) => {
          setRange(field, r)
          close()
        }}
      />
    )
  }

  return (
    <div className="fbar" role="toolbar" aria-label="Filters">
      <Pill
        label="Repository"
        value={repoId === ALL ? 'All' : (repo?.name ?? '')}
        active={repoId !== ALL}
        open={open?.kind === 'repo'}
        onToggle={(o) => setOpen(o ? { kind: 'repo' } : null)}
        onClear={repoId !== ALL ? () => onRepo(ALL) : undefined}
      >
        <RepoMenu
          repos={repos}
          current={repoId}
          onPick={(id) => {
            onRepo(id)
            setOpen(null)
          }}
        />
      </Pill>
      {[DOC_DATE, ...pills].map((field) => (
        <Pill
          key={field.name}
          label={field.name}
          value={pillValue(state, field)}
          active={isActive(state, field)}
          open={open?.kind === 'field' && open.field.name === field.name}
          onToggle={(o) => setOpen(o ? { kind: 'field', field } : null)}
          onClear={isActive(state, field) ? () => clear(field) : undefined}
        >
          {menuFor(field)}
        </Pill>
      ))}
      {more.length > 0 && (
        <Pill label="More filters" icon="plus" active={false} open={open?.kind === 'more'} onToggle={(o) => setOpen(o ? { kind: 'more' } : null)}>
          <MoreMenu fields={more} menuFor={menuFor} />
        </Pill>
      )}
      {(anyFilter || repoId !== ALL) && (
        <button className="clr freset" onClick={() => onChange({ values: {}, ranges: {} })} disabled={!anyFilter}>
          Reset
        </button>
      )}
    </div>
  )
}

/** A filter pill and its dropdown. Active: violet, with the value and an × that clears it. */
function Pill({
  label,
  value = '',
  icon,
  active,
  open,
  onToggle,
  onClear,
  children,
}: {
  label: string
  value?: string
  icon?: 'plus'
  active: boolean
  open: boolean
  onToggle: (open: boolean) => void
  onClear?: () => void
  children: ReactNode
}) {
  const close = useCallback(() => onToggle(false), [onToggle])
  const { root, pop, style } = usePopover(open, close, Math.min(MENU_WIDTH, window.innerWidth - 16))
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && open) {
      e.stopPropagation()
      close()
    }
  }
  return (
    <div className="fpill-wrap" ref={root} onKeyDown={onKey}>
      <span className={`fpill${active ? ' on' : ''}${open ? ' open' : ''}`}>
        <button className="fpill-t" aria-haspopup="dialog" aria-expanded={open} onClick={() => onToggle(!open)}>
          {icon && <Icon name={icon} size={13} />}
          <span className="fpill-l" title={active && value ? `${label}: ${value}` : undefined}>
            {active && value ? `${label}: ${value}` : label}
          </span>
          {!onClear && !icon && <Icon name="chevD" size={14} />}
        </button>
        {onClear && (
          <button className="fpill-x" aria-label={`Clear ${label}`} title={`Clear ${label}`} onClick={onClear}>
            <Icon name="x" size={12} />
          </button>
        )}
      </span>
      {open && (
        <div ref={pop} className="pop fmenu" style={style} role="dialog" aria-label={label}>
          {children}
        </div>
      )}
    </div>
  )
}

function MenuSearch({ value, onChange, placeholder = 'Search' }: { value: string; onChange: (v: string) => void; placeholder?: string }) {
  return (
    <div className="popsearch">
      <span className="psi">
        <Icon name="search" size={15} />
      </span>
      <input aria-label={placeholder} placeholder={placeholder} value={value} autoFocus onChange={(e) => onChange(e.target.value)} />
    </div>
  )
}

function BackRow({ label, onBack }: { label: string; onBack: () => void }) {
  return (
    <button className="fback" onClick={onBack}>
      <Icon name="back" size={14} />
      {label}
    </button>
  )
}

function RepoMenu({ repos, current, onPick }: { repos: RepositorySummary[]; current: string; onPick: (id: string) => void }) {
  const [q, setQ] = useState('')
  const rows = [{ id: ALL, name: 'All repositories' }, ...repos].filter((r) => r.name.toLowerCase().includes(q.trim().toLowerCase()))
  // Long lists a page at a time (no scrollbars in the add-in).
  const pagedRows = usePaged(rows, 8)
  return (
    <>
      {repos.length > 6 && <MenuSearch value={q} onChange={setQ} />}
      <div className="popopts" role="listbox">
        {pagedRows.shown.map((r) => (
          <button key={r.id} role="option" aria-selected={r.id === current} className="popopt" onClick={() => onPick(r.id)}>
            <span className={`radio${r.id === current ? ' checked' : ''}`} />
            <span className="popl">{r.name}</span>
          </button>
        ))}
        {rows.length === 0 && <div className="popempty">No data found</div>}
      </div>
      {pagedRows.pager}
    </>
  )
}

/** V6's CategoryFilterMenu: search, tick several values (with how many documents have each), Clear / Apply. */
function CategoryMenu({ repositoryId, field, current, onApply, onBack }: { repositoryId: string; field: FilterField; current: string[]; onApply: (values: string[]) => void; onBack?: () => void }) {
  const [facets, setFacets] = useState<FacetValue[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [q, setQ] = useState('')
  const [draft, setDraft] = useState<string[]>(current)

  useEffect(() => {
    let alive = true
    getFacets(repositoryId, field.name)
      .then((f) => alive && setFacets(f))
      .catch(() => alive && setFailed(true))
    return () => {
      alive = false
    }
  }, [repositoryId, field.name])

  // Chosen values stay listed even when they are not among the values loaded.
  const all: FacetValue[] = [...current.filter((v) => !facets?.some((f) => f.value === v)).map((value) => ({ value, count: 0 })), ...(facets ?? [])]
  const matching = all.filter((f) => f.value.toLowerCase().includes(q.trim().toLowerCase()))
  const paged = usePaged(matching, 8)
  const shown = paged.shown
  const toggle = (v: string) => setDraft((d) => (d.includes(v) ? d.filter((x) => x !== v) : [...d, v]))

  return (
    <>
      {onBack && <BackRow label={field.name} onBack={onBack} />}
      <MenuSearch value={q} onChange={setQ} />
      <div className="popopts">
        {!facets && !failed && <div className="popempty">Loading…</div>}
        {failed && <div className="popempty">Could not load the values.</div>}
        {facets && shown.length === 0 && <div className="popempty">No data found</div>}
        {shown.map((f) => (
          <label key={f.value} className="popopt">
            <input type="checkbox" className="fcheck" checked={draft.includes(f.value)} onChange={() => toggle(f.value)} />
            <span className="popl">{f.value}</span>
            {f.count > 0 && <span className="fcount">{f.count}</span>}
          </label>
        ))}
      </div>
      {paged.pager}
      <div className="ffoot">
        {draft.length > 0 && <span className="fsel">{draft.length} selected</span>}
        <div className="ffoot-b">
          <button className="btn full" disabled={draft.length === 0 && current.length === 0} onClick={() => onApply([])}>
            Clear
          </button>
          <button className="btn pri full" disabled={draft.length === 0} onClick={() => onApply(draft)}>
            Apply
          </button>
        </div>
      </div>
    </>
  )
}

/** V6's DateFilterMenu (presets, then Custom Range) and NumberFilterMenu (Min / Max). */
function RangeMenu({ kind, label, current, onApply, onBack }: { kind: 'date' | 'number'; label: string; current: Range | null; onApply: (r: Range | null) => void; onBack?: () => void }) {
  const [custom, setCustom] = useState(kind === 'number' || (!!current && !current.preset))
  const [from, setFrom] = useState(current?.preset ? '' : (current?.from ?? ''))
  const [to, setTo] = useState(current?.preset ? '' : (current?.to ?? ''))

  if (kind === 'date' && !custom) {
    return (
      <>
        {onBack && <BackRow label={label} onBack={onBack} />}
        <div className="popopts">
          {DATE_PRESETS.map((p) => (
            <button key={p.value} className="popopt" onClick={() => onApply(presetRange(p.value))}>
              <span className={`radio${current?.preset === p.value ? ' checked' : ''}`} />
              <span className="popl">{p.label}</span>
            </button>
          ))}
          <button className="popopt" onClick={() => setCustom(true)}>
            <span className={`radio${current && !current.preset ? ' checked' : ''}`} />
            <span className="popl">Custom range</span>
            <Icon name="chev" size={14} />
          </button>
        </div>
        <div className="ffoot">
          <div className="ffoot-b">
            <button className="btn full" disabled={!current} onClick={() => onApply(null)}>
              Clear
            </button>
          </div>
        </div>
      </>
    )
  }

  // Swapped when entered the wrong way round (guide §6.5).
  const ordered = (): Range => {
    if (from && to && (kind === 'date' ? from > to : Number(from) > Number(to))) return { from: to, to: from }
    return { from, to }
  }

  return (
    <>
      {kind === 'date' ? <BackRow label="Custom range" onBack={() => setCustom(false)} /> : onBack && <BackRow label={label} onBack={onBack} />}
      <div className="frange">
        {kind === 'date' ? (
          <>
            <label className="lbl" htmlFor="frFrom">
              Start date
            </label>
            <DatePicker id="frFrom" value={from} onChange={setFrom} />
            <label className="lbl" htmlFor="frTo">
              End date
            </label>
            <DatePicker id="frTo" value={to} onChange={setTo} />
          </>
        ) : (
          <div className="grid2">
            <div>
              <label className="lbl" htmlFor="frMin">
                Min
              </label>
              <input id="frMin" className="inp" inputMode="decimal" placeholder="0.00" value={from} onChange={(e) => setFrom(e.target.value.replace(/[^0-9.-]/g, ''))} />
            </div>
            <div>
              <label className="lbl" htmlFor="frMax">
                Max
              </label>
              <input id="frMax" className="inp" inputMode="decimal" placeholder="0.00" value={to} onChange={(e) => setTo(e.target.value.replace(/[^0-9.-]/g, ''))} />
            </div>
          </div>
        )}
      </div>
      <div className="ffoot">
        <div className="ffoot-b">
          <button className="btn full" disabled={!current && !from && !to} onClick={() => onApply(null)}>
            Clear
          </button>
          <button className="btn pri full" disabled={!from && !to} onClick={() => onApply(ordered())}>
            Apply
          </button>
        </div>
      </div>
    </>
  )
}

/** More filters: search the remaining fields, then that field's own menu in the same dropdown. */
function MoreMenu({ fields, menuFor }: { fields: FilterField[]; menuFor: (field: FilterField, back: () => void) => ReactNode }) {
  const [q, setQ] = useState('')
  const [field, setField] = useState<FilterField | null>(null)
  if (field) return <>{menuFor(field, () => setField(null))}</>
  const shown = fields.filter((f) => f.name.toLowerCase().includes(q.trim().toLowerCase()))
  return (
    <>
      <MenuSearch value={q} onChange={setQ} placeholder="Search fields…" />
      <div className="popopts">
        {shown.map((f) => (
          <button key={f.name} className="popopt" onClick={() => setField(f)}>
            <span className="fty">{fieldKind(f) === 'date' ? <Icon name="cal" size={13} /> : fieldKind(f) === 'number' ? '#' : 'Aa'}</span>
            <span className="popl">{f.name}</span>
            <Icon name="chev" size={14} />
          </button>
        ))}
        {shown.length === 0 && <div className="popempty">No data found</div>}
      </div>
    </>
  )
}
