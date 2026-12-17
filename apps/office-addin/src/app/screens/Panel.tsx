import { useCallback, useEffect, useRef, useState } from 'react'

import { displayName, type Session } from '../auth/session'
import { Icon, type IconName } from '../ui/icons'

// The signed-in panel's frame, shared by Outlook and Word: header (Home button, title, icon tabs) and toast. Sign-in is
// Microsoft only and silent, so there is no account sheet or sign-out.

export interface PanelTab<T extends string> {
  id: T
  icon: IconName
  /** Tooltip and screen-reader name of the tab button. */
  label: string
  /** Shown in the header while the tab is open. */
  title: string
}

/**
 * The tab to open: a `?tab=` in the page address first (older manifests had a button per tab), then the last tab used,
 * then `home` (the launcher) when the panel has one, else the first tab.
 */
export function startTab<T extends string>(tabs: readonly PanelTab<T>[], search: string, remembered: string | null, home?: T): T {
  const known = (id: string | null): id is T => id !== null && (id === home || tabs.some((t) => t.id === id))
  const fromRibbon = new URLSearchParams(search).get('tab')
  if (known(fromRibbon)) return fromRibbon
  if (known(remembered)) return remembered
  return home ?? tabs[0]!.id
}

/** The user's name from the token, else their email. */
/** The first name for "Hi Priya", or '' when only an email address is known. */
export function firstNameOf(name: string): string {
  return name.includes('@') ? '' : (name.split(/\s+/)[0] ?? '')
}

export function userName(session: Session): string {
  return displayName(session.accessToken) ?? session.email
}

interface HeaderProps<T extends string> {
  tabs: readonly PanelTab<T>[]
  tab: T
  onTab: (tab: T) => void
  name: string
  /** The tab the first-run tour is pointing at. */
  highlight?: T
  /** The Home button before the title (opens Ask AI). Office draws the EZOFIS logo in its own bar above the panel. */
  onHome?: () => void
  /** The organisation signed in to, under the title; with `onOpen` it opens the organisation switcher. */
  organisation?: { name: string; onOpen?: () => void }
}

export function PanelHeader<T extends string>({ tabs, tab, onTab, highlight, onHome, organisation }: HeaderProps<T>) {
  const current = tabs.find((t) => t.id === tab)
  const title = current?.title ?? 'EZOFIS'
  return (
    <header className="ph nologo">
      {onHome && (
        <button className="ptab homebtn-icon" aria-label="Home" title="Home" onClick={onHome}>
          <Icon name="home" size={20} stroke={1.9} />
        </button>
      )}
      <span className="ptitles">
        <span className="ptitle">{title}</span>
        {organisation?.name &&
          (organisation.onOpen ? (
            <button className="porg" onClick={organisation.onOpen} aria-label={`Organisation: ${organisation.name}. Switch organisation`} title="Switch organisation">
              <span className="ellipsis">{organisation.name}</span>
              <Icon name="chev" size={12} stroke={2} />
            </button>
          ) : (
            <span className="porg" title={organisation.name}>
              <span className="ellipsis">{organisation.name}</span>
            </span>
          ))}
      </span>
      {tabs.map((t) => (
        <button key={t.id} className={t.id === highlight ? 'ptab coach' : 'ptab'} aria-label={t.label} title={t.label} aria-pressed={tab === t.id} onClick={() => onTab(t.id)}>
          <Icon name={t.icon} size={20} stroke={1.9} />
        </button>
      ))}
    </header>
  )
}


/** A short confirmation at the bottom of the panel that disappears after 2.8 s, as in the prototypes. */
export function useToast(): [string | null, (text: string) => void] {
  const [toast, setToast] = useState<string | null>(null)
  const timer = useRef<number | undefined>(undefined)
  const show = useCallback((text: string) => {
    setToast(text)
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setToast(null), 2800)
  }, [])
  useEffect(() => () => window.clearTimeout(timer.current), [])
  return [toast, show]
}

export function Toast({ text }: { text: string | null }) {
  if (!text) return null
  return (
    <div className="toast" role="status">
      <Icon name="check" size={16} stroke={2.4} />
      <span>{text}</span>
    </div>
  )
}
