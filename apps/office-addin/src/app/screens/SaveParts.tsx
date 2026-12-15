import { useState, type ReactNode } from 'react'

import { folderToValues, valuesToFolderPath, type BrowseStructure, type RepositorySummary } from '../api/repositories'
import type { FormField } from '../api/save'
import { DatePicker } from '../ui/DatePicker'
import { Icon, type IconName } from '../ui/icons'
import { SlowHint } from '../ui/States'
import { Select } from '../ui/Select'
import { FolderSheet, type FolderChoice } from './FolderSheet'

// Parts of the Save screen that Outlook's "Save email" and Word's "Save this document" share, drawn as in both
// prototypes: the four steps, the reading animation, banners, field inputs, the folder picker,
// "After saving", and the done screen's tiles.

/** Between the levels of a folder path: Accounts Payable › Invoice › Velotics. */
export const PATH_SEP = ' › '

export type AfterSave = 'none' | 'start' | 'link'

const STEP_NAMES = ['Received', 'Analysis', 'Fields', 'Done']

export function sizeLabel(bytes: number): string {
  if (!bytes) return ''
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function errorText(e: unknown, fallback: string): string {
  return e instanceof Error && e.message ? e.message : fallback
}

export function statusPillClass(status: string): string {
  return `pill ${/approved|completed/i.test(status) ? 'ok' : /draft/i.test(status) ? 'dr' : ''}`
}

export function Steps({ n, label, sub }: { n: number; label: string; sub: string }) {
  return (
    <div className="steps" aria-label={`Step ${n} of 4: ${label}`}>
      {STEP_NAMES.map((name, idx) => {
        const i = idx + 1
        const cls = i < n || n === 4 ? 'done' : i === n ? 'act' : ''
        return (
          <span key={name} className="step">
            <span className={`sd ${cls}`} title={name}>
              {cls === 'done' ? <Icon name="check" size={14} stroke={3} /> : i}
            </span>
            {i === n && (
              <span className="sname">
                <b>{label}</b>
                <span>{sub}</span>
              </span>
            )}
            {i < 4 && <span className={`sl ${i < n || n === 4 ? 'done' : ''}`} />}
          </span>
        )
      })}
    </div>
  )
}

/** Step 2: skeleton fields with a spinner while EZOFIS AI reads. */
export function Analysis({ sub, card, title, reading, overlay, steps = true }: { sub: string; card: ReactNode; title: string; reading: string; overlay: string; steps?: boolean }) {
  return (
    <div className={steps ? 'pbody' : 'pbody nosteps'}>
      {steps && <Steps n={2} label="Analysis" sub={sub} />}
      {card}
      <div className="ch">
        <span className="ic">
          <Icon name="spark" size={18} />
        </span>
        <div>
          <div className="ch-title">{title}</div>
          <div className="meta">{reading}</div>
        </div>
      </div>
      <div className="skel">
        <div style={{ opacity: 0.7 }}>
          {[90, 120, 70, 110, 80].map((w) => (
            <div key={w}>
              <div className="sk" style={{ width: w }} />
              <div className="skf" />
            </div>
          ))}
        </div>
        <div className="skel-over">
          <span className="spin" aria-hidden="true" />
          <span>{overlay}</span>
          <SlowHint text="Still reading… large files can take up to a minute." />
        </div>
      </div>
    </div>
  )
}

/** Orange notice banner (info icon). */
export function Notice({ children, alert = false }: { children: ReactNode; alert?: boolean }) {
  return (
    <div className="banner" role={alert ? 'alert' : 'status'}>
      <span className="or">
        <Icon name="info" size={16} />
      </span>
      {children}
    </div>
  )
}

/** Green "ready" banner. */
export function ReadyBanner({ children }: { children: ReactNode }) {
  return (
    <div className="banner ok" role="status">
      <span className="g">
        <Icon name="check" size={16} />
      </span>
      {children}
    </div>
  )
}

/** "Change" picker row (repository, folder). */
/** `locked`: shown but not changeable (no "Change"), e.g. the folder of a new version. */
const AiMark = () => (
  <span className="v" title="Filled by EZOFIS AI">
    <Icon name="scan" size={15} />
    <span className="sr">Filled by EZOFIS AI</span>
  </span>
)

export function PickRow({ label, required, warn, ai, disabled, locked, title, onClick, children }: { label: string; required?: boolean; warn?: boolean; ai?: boolean; disabled?: boolean; locked?: boolean; title?: string; onClick: () => void; children: ReactNode }) {
  return (
    <div className="fld">
      <div className="lbl lrow">
        <span>
          {label} {required && <span className="req">*</span>}
        </span>
        {ai && <AiMark />}
      </div>
      <button type="button" id="sf-folder" className={`pickf ${warn ? 'warn' : ''}`} onClick={onClick} disabled={disabled || locked} title={title}>
        <span className="v">
          <Icon name="folder" size={16} stroke={1.8} />
        </span>
        <span style={{ flex: 1, minWidth: 0 }}>{children}</span>
        {!locked && <span className="chg">Change</span>}
      </button>
    </div>
  )
}

/**
 * The form's "Folder" (guide §4.3, §6.8): the repository and its folder in one picker, e.g. "Accounts Payable ›
 * Invoice › Velotics Inc.". Choosing a folder in another repository is how the repository changes.
 */
export function FolderField({
  repos,
  repoId,
  structure,
  values,
  ai,
  disabled,
  locked,
  title,
  onChoose,
  onToast,
}: {
  repos: RepositorySummary[]
  repoId: string
  structure: BrowseStructure | null
  values: Record<string, string>
  /** The repository was suggested by EZOFIS AI. */
  ai: boolean
  disabled: boolean
  locked?: boolean
  title?: string
  onChoose: (choice: FolderChoice) => void
  onToast: (text: string) => void
}) {
  const [open, setOpen] = useState(false)
  const repoName = repos.find((r) => r.id === repoId)?.name
  const path = structure ? valuesToFolderPath(structure, values) : []
  return (
    <>
      <PickRow label="Folder" required warn={!repoId} ai={ai && !!repoId} disabled={disabled} locked={locked} title={title} onClick={() => setOpen(true)}>
        {repoName ? [repoName, ...path].join(PATH_SEP) : <span className="muted">Choose a folder</span>}
      </PickRow>
      {open && (
        <FolderSheet
          repos={repos}
          current={{ repositoryId: repoId, path }}
          onSelect={(choice) => {
            setOpen(false)
            onChoose(choice)
          }}
          onClose={() => setOpen(false)}
          onToast={onToast}
        />
      )}
    </>
  )
}

/** The form values for a chosen folder: its folder-structure fields set to the folder's names. */
export function folderChoiceValues(choice: FolderChoice): Record<string, string> {
  return choice.structure ? folderToValues(choice.structure, choice.path) : {}
}

/**
 * The repository's fields, with the scan icon on values EZOFIS AI filled and an orange border on empty required ones.
 * `locked`: fields shown but not editable (Word's new version keeps the existing file's folder fields).
 */
export function FieldInputs({ fields, values, aiFilled, disabled: allDisabled, onChange, locked }: { fields: FormField[]; values: Record<string, string>; aiFilled: Set<string>; disabled: boolean; onChange: (name: string, value: string) => void; locked?: Set<string> }) {
  return (
    <>
      {fields.map((f) => {
        const disabled = allDisabled || !!locked?.has(f.name)
        const value = values[f.name] ?? ''
        const warn = f.required && !value.trim() ? ' warn' : ''
        const id = `sf-${f.name}`
        const set = (v: string) => onChange(f.name, v)
        return (
          <div key={f.name} className="fld">
            <div className="lbl lrow">
              <label htmlFor={id}>
                {f.label} {f.required && <span className="req">*</span>}
              </label>
              {aiFilled.has(f.name) && value && <AiMark />}
            </div>
            {f.kind === 'select' ? (
              // As in V6's upload form: searchable, and a value that is not in the list can be typed in.
              <Select id={id} value={value} options={f.options} onChange={set} disabled={disabled} warn={!!warn} creatable />
            ) : f.kind === 'yesno' ? (
              <Select id={id} value={value} options={YES_NO} onChange={set} disabled={disabled} warn={!!warn} />
            ) : f.kind === 'date' ? (
              <DatePicker id={id} value={value} onChange={set} disabled={disabled} warn={!!warn} />
            ) : f.kind === 'textarea' ? (
              <textarea id={id} className={`inp${warn}`} value={value} onChange={(e) => set(e.target.value)} disabled={disabled} />
            ) : (
              <input
                id={id}
                className={`inp${warn}`}
                type={f.kind === 'datetime' ? 'datetime-local' : f.kind}
                value={value}
                placeholder={`Enter ${f.label.toLowerCase()}`}
                onChange={(e) => set(e.target.value)}
                disabled={disabled}
              />
            )}
          </div>
        )
      })}
    </>
  )
}

const YES_NO = [
  { value: 'true', label: 'Yes' },
  { value: 'false', label: 'No' },
]

const AFTER_OPTIONS = [
  { value: 'none', label: 'Just save' },
  { value: 'start', label: 'Start a workflow request' },
  { value: 'link', label: 'Link to an existing workflow' },
]

export function AfterSaving({ value, disabled, onChange }: { value: AfterSave; disabled: boolean; onChange: (v: AfterSave) => void }) {
  return (
    <div className="fld">
      <label className="lbl" htmlFor="sf-after">
        After saving <span className="muted">(optional)</span>
      </label>
      <Select id="sf-after" value={value} options={AFTER_OPTIONS} disabled={disabled} onChange={(v) => onChange(v as AfterSave)} />
    </div>
  )
}

/** Scrolls to and focuses the first empty required field. */
export function focusField(name: string): void {
  const el = document.getElementById(`sf-${name}`)
  el?.focus()
  el?.scrollIntoView({ block: 'center' })
}

export function DoneHead() {
  return (
    <div className="done-head">
      <span className="done-check">
        <Icon name="check" size={26} stroke={2.6} />
      </span>
      <div>Saved to EZOFIS</div>
    </div>
  )
}

/** The done screen's tiles. Without `onAsk` (Outlook): Open, Start workflow, Link to workflow in one row of three. */
export function DoneTiles({ onAsk, onOpen, onStart, onLink }: { onAsk?: () => void; onOpen: () => void; onStart: () => void; onLink: () => void }) {
  // What to do next: one card, the actions side by side; hovering one fills its icon.
  const items: { icon: IconName; label: string; onClick: () => void }[] = [
    ...(onAsk ? [{ icon: 'spark' as IconName, label: 'Ask AI', onClick: onAsk }] : []),
    { icon: 'open', label: 'Open', onClick: onOpen },
    { icon: 'flow', label: 'Start workflow', onClick: onStart },
    { icon: 'flowlink', label: 'Link to workflow', onClick: onLink },
  ]
  return (
    <div className="dmenu" role="group" aria-label="Next steps">
      {items.map((r) => (
        <button key={r.label} className="dmenu-item" onClick={r.onClick}>
          <span className="tic">
            <Icon name={r.icon} size={20} />
          </span>
          {r.label}
        </button>
      ))}
    </div>
  )
}
