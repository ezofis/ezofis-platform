import { useCallback, useMemo, useState, type Dispatch, type SetStateAction } from 'react'

import { hasSeveralOrganisations, type Session } from '../auth/session'
import { AskScreen, type AskSource } from './AskScreen'
import { Find, type OfficeAction } from './Find'
import { OrganisationSheet } from './OrganisationSheet'
import { PanelHeader, Toast, firstNameOf, startTab as startPanelTab, userName, useToast, type PanelTab } from './Panel'
import { SaveScreen, type SaveSource } from './SaveScreen'
import type { OrganisationControl } from './SilentGate'
import { Tour, tourPending, type TourStep } from './Tour'
import { LinkWorkflowSheet, StartWorkflowSheet, type OpenWorkflow, type WorkflowTarget } from './WorkflowSheets'

// The one EZOFIS panel for every Office app: header (Home button, title, tabs), Ask AI, Find and Save, the workflow
// sheets, the first-use tour and toasts. What differs per app (what is open, what Save saves, where an answer is
// inserted, which tab opens first) comes from the app's ShellConfig; the screens never mix apps' data (each app keeps
// its own storage keys via storageKey()).

export type ShellTab = 'ai' | 'find' | 'save'

export interface AskProps {
  /** True while the Ask AI tab is open. */
  active: boolean
  tenantId: string
  firstName: string
  onToast: (text: string) => void
  /** A question sent from Find ("Ask AI about it"). */
  question: { id: number; text: string } | null
  /** A source chip was clicked: search for it in Find. */
  onSearch: (query: string) => void
  /** Opens the Save (Archive) tab, e.g. from "This email hasn't been saved to EZOFIS yet". */
  onOpenSave?: () => void
}

export interface SaveProps {
  /** True while the Save tab is open. */
  active: boolean
  session: Session
  onToast: (text: string) => void
  /** Leave the tab (Cancel). */
  onLeave: () => void
  onWorkflow: OpenWorkflow
}

export interface ShellConfig {
  /** Header tabs: Ask AI, Find, Save (Save's label names what this app saves). */
  tabs: PanelTab<ShellTab>[]
  /** The first-use tour. */
  tour: TourStep<ShellTab>[]
  /** The tab the pane opens on when no `?tab=` asks for one. */
  firstTab: () => ShellTab
  /** Find's row action for this app (Attach to new email, Open in new document). */
  officeAction: (tenantId: string) => OfficeAction
  /** What Ask AI's "This email / This document" is about, and how it answers. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ask: AskSource<any>
  /** What Save saves, and what happens after. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  save: SaveSource<any>
  /** App-specific reactions while the panel is open (Outlook: another email selected → Save). */
  useAppEffects?: (session: Session, setTab: Dispatch<SetStateAction<ShellTab>>) => void
}

/** The tab to open: `?tab=` (older manifests), else the app's first tab. */
export function shellStartTab(config: ShellConfig, search: string): ShellTab {
  return startPanelTab(config.tabs, search, null, config.firstTab())
}

function noEffects() {}

interface Props {
  config: ShellConfig
  session: Session
  /** Switching organisation (an account in several). Absent: the organisation name is only shown. */
  organisation?: OrganisationControl
}

export function Shell({ config, session, organisation }: Props) {
  const [tab, setTab] = useState<ShellTab>(() => shellStartTab(config, window.location.search))
  const [orgSheet, setOrgSheet] = useState(false)
  const canSwitch = !!organisation && hasSeveralOrganisations(session)
  const [toast, showToast] = useToast()
  const [tour, setTour] = useState(() => tourPending())
  const [coach, setCoach] = useState<ShellTab | undefined>(undefined)
  const [question, setQuestion] = useState<{ id: number; text: string } | null>(null)
  const [findSearch, setFindSearch] = useState<{ id: number; text: string } | null>(null)
  const [workflowSheet, setWorkflowSheet] = useState<{ kind: 'start' | 'link'; target: WorkflowTarget; onDone?: (s: string) => void } | null>(null)
  const openWorkflow = useCallback<OpenWorkflow>((kind, target, onDone) => setWorkflowSheet({ kind, target, onDone }), [])
  const officeAction = useMemo(() => config.officeAction(session.tenantId), [config, session.tenantId])
  const name = userName(session)
  const firstName = firstNameOf(name)
  ;(config.useAppEffects ?? noEffects)(session, setTab)

  const askAbout = useCallback((text: string) => {
    setQuestion({ id: Date.now(), text })
    setTab('ai')
  }, [])

  const searchFor = useCallback((text: string) => {
    setFindSearch({ id: Date.now(), text })
    setTab('find')
  }, [])

  return (
    <aside className="panel" aria-label="EZOFIS panel">
      <PanelHeader
        tabs={config.tabs}
        tab={tab}
        onTab={setTab}
        name={name}
        highlight={tour ? coach : undefined}
        onHome={() => setTab('ai')}
        organisation={{ name: session.tenantName, onOpen: canSwitch ? () => setOrgSheet(true) : undefined }}
      />

      {/* Tabs stay mounted, so a conversation, a search or a half-filled form survives switching tabs. */}
      <div className="tabwrap" hidden={tab !== 'ai'}>
        <AskScreen source={config.ask} active={tab === 'ai'} tenantId={session.tenantId} firstName={firstName} onToast={showToast} question={question} onSearch={searchFor} onOpenSave={() => setTab('save')} />
      </div>
      <div className="tabwrap" hidden={tab !== 'find'}>
        <Find session={session} onToast={showToast} onAsk={askAbout} searchRequest={findSearch} officeAction={officeAction} />
      </div>
      <div className="tabwrap" hidden={tab !== 'save'}>
        <SaveScreen source={config.save} active={tab === 'save'} session={session} onToast={showToast} onLeave={() => setTab('ai')} onWorkflow={openWorkflow} />
      </div>

      {orgSheet && canSwitch && (
        <OrganisationSheet tenants={session.tenants!} currentId={session.tenantId} onSwitch={organisation!.switchTo} onClose={() => setOrgSheet(false)} />
      )}

      {workflowSheet?.kind === 'start' && (
        <StartWorkflowSheet target={workflowSheet.target} onClose={() => setWorkflowSheet(null)} onToast={showToast} onDone={(summary) => workflowSheet.onDone?.(summary)} />
      )}
      {workflowSheet?.kind === 'link' && (
        <LinkWorkflowSheet target={workflowSheet.target} onClose={() => setWorkflowSheet(null)} onToast={showToast} onDone={(summary) => workflowSheet.onDone?.(summary)} />
      )}


      {tour && (
        <Tour
          steps={config.tour}
          onStep={(step) => {
            setCoach(step.tab)
            if (step.tab) setTab(step.tab)
          }}
          onClose={() => {
            setTour(false)
            setCoach(undefined)
          }}
        />
      )}

      <Toast text={toast} />
    </aside>
  )
}
