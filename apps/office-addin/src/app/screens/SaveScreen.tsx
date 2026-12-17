import { useCallback, useEffect, useRef, useState } from 'react'

import { getItemStatus } from '../api/items'
import {
  folderFieldValues,
  getBrowseStructure,
  getRepository,
  listRepositories,
  valuesToFolderPath,
  type BrowseStructure,
  type RepositorySummary,
} from '../api/repositories'
import { formFields, freeFileName, linkRelated, missingRequired, readFieldsFromFile, uploadToRepository, type FormField, type SavedRecord } from '../api/save'
import { noRepositoriesMessage } from '../auth/organisations'
import type { Session } from '../auth/session'
import { config } from '../config'
import { storageKey } from '../host'
import { openInBrowser } from '../office/browser'
import { Icon, type IconName } from '../ui/icons'
import { usePaged } from '../ui/Pager'
import { Select } from '../ui/Select'
import { ErrorState, Loading } from '../ui/States'
import { logIssue, logStep } from '../log'
import { DocumentDetails } from './DocumentDetails'
import { FolderSheet, type FolderChoice } from './FolderSheet'
import { clearDraft, loadDraft, saveDraft, type DraftScope } from './saveDrafts'
import {
  AfterSaving,
  Analysis,
  FieldInputs,
  FolderField,
  Notice,
  ReadyBanner,
  errorText,
  focusField,
  folderChoiceValues,
  sizeLabel,
  type AfterSave,
} from './SaveParts'
import type { SaveProps } from './Shell'
import type { WorkflowTarget } from './WorkflowSheets'

// The one Save screen for every Office app. Each app gives a SaveSource: what is open and what of it can be saved (an
// email and its attachments, or the document), the free values it already knows, what EZOFIS AI reads, and what happens
// after saving. The screen never touches Office itself.
//
// AI credits: opening Save costs nothing. The form starts from what the item itself says and the last repository used;
// EZOFIS AI (folder suggestion, then fields read from a ticked file) runs only on "Fill with EZOFIS AI", and its result
// is kept with the draft, so an item is not read twice.

/** One thing that can be saved: the email, an attachment, the document. */
export interface SaveEntry {
  key: string
  name: string
  size: number
  contentType: string
  icon: IconName
  /** The email: saved first; the other entries are linked to it in EZOFIS. */
  primary?: boolean
  on: boolean
  /** Why it cannot be saved, if it cannot. */
  unavailable: string | null
  /** While saving: its progress. */
  status?: 'waiting' | 'saving' | 'done' | 'failed'
}

/** The EZOFIS document the open one came from (Word): it can be saved as its next version. */
export interface Linked {
  repositoryId: string
  itemId: string
  fileName: string
  version: number
  /** Its stored field values. */
  fields: Record<string, unknown>
  /** Who saved it last, when EZOFIS has a readable name. */
  savedBy: string
}

/** What is open, as Save shows it. */
export interface SaveTarget {
  /** Identifies it, for drafts and for coming back to it; '' = no draft can be kept. */
  key: string
  title: string
  meta: string
  icon: IconName
  /** The icon box's colour: 'blu' for an email, 'v' for a document. */
  tone: 'blu' | 'v'
  entries: SaveEntry[]
  /** Saved before from this computer (Outlook): opens on Done. */
  record?: SavedRecord | null
  /** The EZOFIS document it came from (Word). */
  linked?: Linked | null
  /** Something to tell about it on the form (e.g. the EZOFIS document it came from could not be found). */
  note?: string | null
}

export interface SaveSource<T extends SaveTarget = SaveTarget> {
  /** "email" / "document": in "Email details", "Choose the folder to archive this email in". */
  noun: string
  /** Shown when nothing is open (Outlook with no email selected). */
  noTarget: string
  /** Done shows the saved file's version (Word). */
  showVersion?: boolean
  /** The account drafts belong to. */
  account: (session: Session) => string
  /** The open item's key right now ('' = nothing open), to notice it changed. */
  currentKey: () => string
  /** Reads what is open (no AI); null when nothing is. */
  load: (tenantId: string) => Promise<T | null>
  /** The open item changed (Outlook: another email selected). */
  onChanged?: (handler: () => void) => () => void
  /** Values the item itself gives, free (subject, sender, date; a linked document's stored values). */
  initialValues: (target: T, fields: FormField[], repositoryId: string) => Record<string, string>
  /** An entry's content. */
  content: (target: T, entry: SaveEntry) => Promise<Blob>
  /**
   * The name an entry is saved under. `unique`: make it free in its folder first, so it is not a new version of the file
   * that has it (Word's "Separate new document"); false: exactly this name, and the repository's Version Strategy
   * decides what happens when the folder already has it, as for any upload in V6.
   */
  fileName: (target: T, entry: SaveEntry, fields: FormField[], values: Record<string, string>) => { name: string; unique: boolean }
  /** The link on the success screen that archives the same item again in another repository (Outlook: "Do you want to save this mail to another folder?"). */
  saveAgainLabel: string
  /** Saved: remember it (Outlook: record and "Saved in EZOFIS" bar; Word: the link in the document). */
  afterSave: (target: T, outcome: Outcome, tenantId: string) => void
  /** Values a workflow form can be filled from. */
  workflowKnown: (target: T) => Record<string, string>
  /** A workflow was started or linked after saving. */
  afterWorkflow?: (target: T, summary: string, tenantId: string) => void
}

export interface Outcome {
  repositoryId: string
  repositoryName: string
  saved: { key: string; name: string; itemId: string; primary: boolean; version: number }[]
  /** Files that could not be saved; `key` is the entry, so one can be tried again on its own. */
  failed: { key: string; name: string; error: string }[]
  values: Record<string, string>
  folder?: string
  type?: string
  status?: string
  workflow?: string
  /** Shown from the record of an earlier save, not from a save just now. */
  fromRecord?: boolean
}

/** One item's form, kept while other items are opened in this session. */
interface Form {
  repos: RepositorySummary[]
  repoId: string
  fields: FormField[]
  values: Record<string, string>
  aiFilled: Set<string>
  entries: SaveEntry[]
  structure: BrowseStructure | null
  aiFolder: boolean
  aiDone: boolean
  note: string | null
  after: AfterSave
  saveAs: SaveAs
}

export type SaveAs = 'version' | 'separate'

/** 'folder': choose the folder first; 'extracting': its fields are read from the ticked files (as V6 does). */
type Phase = 'none' | 'loading' | 'folder' | 'extracting' | 'fields' | 'saving' | 'done'

const STATUS_TEXT = { waiting: 'Waiting', saving: 'Uploading', done: 'Uploaded', failed: 'Not uploaded' } as const
const lastRepoKey = (tenantId: string) => storageKey(`saveRepository.${tenantId}`)
/** EZOFIS OCR reads files up to this size; larger ones are saved but not read. */
const MAX_OCR_BYTES = 15 * 1024 * 1024

export function saveAsLabel(kind: SaveAs, currentVersion: number): string {
  return kind === 'version' ? `New version (v${Math.max(currentVersion, 0) + 1}) of existing file` : 'Separate new document'
}

const typeOf = (values: Record<string, string>) => Object.entries(values).find(([k, v]) => /document.?type|doc.?type/i.test(k) && v.trim())?.[1]

export function SaveScreen<T extends SaveTarget>({ source, active, session, onToast, onLeave, onWorkflow }: SaveProps & { source: SaveSource<T> }) {
  const tenantId = session.tenantId
  const [phase, setPhase] = useState<Phase>(() => (source.currentKey() ? 'loading' : 'none'))
  const [target, setTarget] = useState<T | null>(null)
  const [repos, setRepos] = useState<RepositorySummary[]>([])
  const [repoId, setRepoId] = useState('')
  const [fields, setFields] = useState<FormField[]>([])
  const [values, setValues] = useState<Record<string, string>>({})
  const [aiFilled, setAiFilled] = useState<Set<string>>(new Set())
  const [entries, setEntries] = useState<SaveEntry[]>([])
  const [note, setNote] = useState<string | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [showErr, setShowErr] = useState(false)
  const [structure, setStructure] = useState<BrowseStructure | null>(null)
  const [aiFolder, setAiFolder] = useState(false)
  /** EZOFIS AI already read this item (in this session or as kept in its draft). */
  const [aiDone, setAiDone] = useState(false)
  const [progress, setProgress] = useState({ done: 0, total: 0 })
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  const [after, setAfter] = useState<AfterSave>('none')
  const [saveAs, setSaveAs] = useState<SaveAs>('separate')
  const [retrying, setRetrying] = useState<string | null>(null)
  /** Archive's first step: the folder picker. */
  const [folderOpen, setFolderOpen] = useState(false)
  const [hasDraft, setHasDraft] = useState(false)
  const [draftSaved, setDraftSaved] = useState(false)
  const run = useRef(0)
  /** The key of the item the form is for; null = load again when the tab opens. */
  const loadedFor = useRef<string | null>(null)
  const activeRef = useRef(active)
  activeRef.current = active
  const forms = useRef(new Map<string, Form>())
  const formAt = useRef(new Map<string, number>())
  const draftScope = useRef<DraftScope | null>(null)
  const baseline = useRef<{ key: string; json: string } | null>(null)

  const loadRepository = useCallback(
    /** Loads a repository's form: `keep` first, then what the item itself gives. */
    async (id: string, item: T, keep: Record<string, string> = {}) => {
      const detail = await getRepository(id)
      const list = formFields(detail.fields)
      const initial = source.initialValues(item, list, id)
      const next: Record<string, string> = {}
      for (const f of list) next[f.name] = keep[f.name] ?? initial[f.name] ?? ''
      setRepoId(id)
      setFields(list)
      setValues(next)
      setStructure(null)
      getBrowseStructure(id)
        .then((st) => setStructure(st.folderFields.length ? st : null))
        .catch(() => setStructure(null))
      window.localStorage.setItem(lastRepoKey(tenantId), id)
      return list
    },
    [source, tenantId],
  )

  /** Done for an item saved before (from its record), with its current status. */
  const showSaved = useCallback((record: SavedRecord) => {
    const repositoryId = record.repositoryId ?? ''
    const items = record.items ?? []
    setOutcome({
      repositoryId,
      repositoryName: record.repositoryName,
      saved: items.map((i) => ({ key: i.itemId, name: i.name, itemId: i.itemId, primary: i.isEmail, version: 0 })),
      failed: [],
      values: {},
      folder: record.folder ?? record.repositoryName,
      type: record.type,
      workflow: record.workflow,
      fromRecord: true,
    })
    setPhase('done')
    const first = items.find((i) => i.isEmail) ?? items[0]
    if (repositoryId && first) {
      getItemStatus(repositoryId, first.itemId)
        .then((status) => status && setOutcome((o) => (o?.fromRecord ? { ...o, status } : o)))
        .catch(() => undefined)
    }
  }, [])

  const restore = useCallback((f: Form) => {
    setRepos(f.repos)
    setRepoId(f.repoId)
    setFields(f.fields)
    setValues(f.values)
    setAiFilled(f.aiFilled)
    setEntries(f.entries)
    setStructure(f.structure)
    setAiFolder(f.aiFolder)
    setAiDone(f.aiDone)
    setNote(f.note)
    setAfter(f.after)
    setSaveAs(f.saveAs)
    setPhase('fields')
  }, [])

  /**
   * Opens the form for what is open: Done for an item saved before, this session's form or the stored draft if there
   * is one, otherwise a form filled from the item itself (no AI). `fresh`: start again (Save again, Discard draft).
   */
  const open = useCallback(
    async (fresh = false) => {
      const ticket = ++run.current
      setOutcome(null)
      setShowErr(false)
      setNote(null)
      setLoadError(null)
      setDraftSaved(false)
      baseline.current = null
      let item: T | null
      try {
        item = await source.load(tenantId)
      } catch (e) {
        if (ticket !== run.current) return
        setTarget(null)
        logIssue('Save', `Could not read the open ${source.noun}`, e)
        setLoadError(`Could not read this ${source.noun}: ${errorText(e, 'please try again.')}`)
        setPhase('fields')
        return
      }
      if (ticket !== run.current) return
      setTarget(item)
      setNote(item?.note ?? null)
      if (!item) {
        loadedFor.current = source.currentKey()
        setPhase('none')
        return
      }
      const key = item.key
      loadedFor.current = source.currentKey()
      const scope: DraftScope = { account: source.account(session), tenantId, messageId: key }
      draftScope.current = key ? scope : null
      const stored = fresh || !key ? null : loadDraft(scope)
      setHasDraft(!!stored)
      if (!fresh && item.record?.items?.length) return showSaved(item.record)
      const form = fresh ? undefined : forms.current.get(key)
      if (form && !(stored && stored.at > (formAt.current.get(key) ?? 0))) return restore(form)
      forms.current.delete(key)

      setPhase('loading')
      setEntries(item.entries)
      setAiFilled(new Set())
      setAiFolder(false)
      setAiDone(false)
      setAfter('none')
      setSaveAs(item.linked ? 'version' : 'separate')
      try {
        const list = await listRepositories()
        if (ticket !== run.current) return
        setRepos(list)
        if (!list.length) {
          setNote(noRepositoriesMessage(session))
          setPhase('fields')
          return
        }
        // The stored draft: the form as the user left it (EZOFIS AI's earlier result included).
        if (stored && list.some((r) => r.id === stored.repoId)) {
          try {
            await loadRepository(stored.repoId, item, stored.values)
            if (ticket !== run.current) return
            setEntries((cur) => cur.map((e) => ({ ...e, on: !e.unavailable && (stored.on[e.key] ?? e.on) })))
            setAiFilled(new Set(stored.aiFilled))
            setAiFolder(stored.aiFolder)
            setAiDone(!!stored.aiDone)
            setAfter(stored.after)
            if (stored.saveAs && item.linked) setSaveAs(stored.saveAs)
            setPhase('fields')
            return
          } catch {
            // Its repository could not be loaded: start from the item instead.
          }
        }
        // A new version of an EZOFIS document stays in its folder, with its stored values: no folder to choose.
        const linkedRepo = item.linked && list.find((r) => r.id === item.linked!.repositoryId)?.id
        if (linkedRepo) {
          await loadRepository(linkedRepo, item)
        } else {
          // Archive starts with the folder; its fields are read once it is chosen.
          setRepoId('')
          setFields([])
          setValues({})
          setStructure(null)
          setFolderOpen(true)
          if (ticket === run.current) setPhase('folder')
          return
        }
      } catch (e) {
        logIssue('Save', 'Could not load the repositories for the form', e)
        if (ticket === run.current) setLoadError(errorText(e, "Couldn't load your EZOFIS repositories. Check your connection, then try again."))
      }
      if (ticket === run.current) setPhase('fields')
    },
    [source, tenantId, session, loadRepository, showSaved, restore],
  )

  /**
   * Reads the folder's fields from the email and the ticked attachments (or the document), as V6's upload does:
   * each file goes to EZOFIS OCR with the repository's fields; the first value found for a field is used, and only
   * empty fields are filled. Uses AI credits: it runs because the user chose a folder.
   */
  async function extract(item: T, repositoryId: string, list: FormField[], ticket: number) {
    const ticked = entries.filter((e) => e.on && !e.unavailable && e.size <= MAX_OCR_BYTES)
    if (!list.length || !ticked.length) return
    logStep('Save', `Extracting fields from ${ticked.length} file(s) for the chosen folder`)
    const filled = new Set<string>()
    const failed: string[] = []
    for (const entry of ticked) {
      const name = source.fileName(item, entry, list, {}).name
      try {
        const found = await readFieldsFromFile(repositoryId, await source.content(item, entry), name, list)
        if (ticket !== run.current) return
        setValues((cur) => {
          const next = { ...cur }
          for (const [k, v] of Object.entries(found)) {
            if (v && !next[k]) {
              next[k] = v
              filled.add(k)
            }
          }
          return next
        })
      } catch (e) {
        logIssue('Save', `Could not extract fields from ${name}`, e)
        failed.push(entry.primary ? `the ${source.noun}` : entry.name)
      }
    }
    setAiFilled(new Set(filled))
    setAiDone(true)
    logStep('Save', `Extracted ${filled.size} field(s)${failed.length ? `; ${failed.length} file(s) could not be read` : ''}`)
    if (failed.length) setNote(`Couldn't read the fields from ${failed.join(', ')}. Please check and fill in the fields.`)
  }

  /** A folder from "Choose a folder": its repository's form (another repository reads the fields again), its values. */
  async function chooseFolder(choice: FolderChoice) {
    if (!target) return
    const item = target
    setFolderOpen(false)
    const newRepository = choice.repositoryId !== repoId || !fields.length
    if (!newRepository) {
      setAiFolder(false)
      setValues((cur) => ({ ...cur, ...folderChoiceValues(choice) }))
      return
    }
    const ticket = ++run.current
    setPhase('extracting')
    setNote(null)
    try {
      const list = await loadRepository(choice.repositoryId, item, repoId ? values : {})
      if (ticket !== run.current) return
      setAiFilled(new Set())
      setSaveAs('separate')
      setAiFolder(false)
      setValues((cur) => ({ ...cur, ...folderChoiceValues(choice) }))
      await extract(item, choice.repositoryId, list, ticket)
    } catch (e) {
      logIssue('Save', 'Could not load the chosen folder\'s repository', e)
      onToast(errorText(e, "Couldn't load that folder. Please try again."))
      if (ticket === run.current && !fields.length) {
        setPhase('folder')
        return
      }
    }
    if (ticket === run.current) setPhase('fields')
  }

  // Keep this item's form while it is open, and autosave what the user changed as a draft (partial values too).
  useEffect(() => {
    if (phase !== 'fields' || !target) return
    const key = target.key
    forms.current.set(key, { repos, repoId, fields, values, aiFilled, entries, structure, aiFolder, aiDone, note, after, saveAs })
    formAt.current.set(key, Date.now())
    const scope = draftScope.current
    if (!scope || !repoId) return
    const draft = { repoId, values, on: Object.fromEntries(entries.map((e) => [e.key, e.on])), after, aiFilled: [...aiFilled], aiFolder, aiDone, saveAs }
    const json = JSON.stringify(draft)
    if (baseline.current?.key !== key) {
      // The form as first filled in (or as restored) is the starting point, except EZOFIS AI's result, which is
      // worth keeping so it is not paid for again.
      baseline.current = { key, json: aiDone ? '' : json }
      if (!aiDone) return
    }
    if (json === baseline.current.json) return
    const timer = window.setTimeout(() => {
      if (!saveDraft(scope, draft)) {
        logIssue('Drafts', 'Could not keep the draft on this computer (browser storage is blocked or full)')
        return
      }
      baseline.current = { key, json }
      setHasDraft(true)
      setDraftSaved(true)
    }, 600)
    return () => window.clearTimeout(timer)
  }, [phase, target, repos, repoId, fields, values, aiFilled, entries, structure, aiFolder, aiDone, note, after, saveAs])

  useEffect(() => {
    if (!draftSaved) return
    const timer = window.setTimeout(() => setDraftSaved(false), 2000)
    return () => window.clearTimeout(timer)
  }, [draftSaved])

  // Load when the tab is open and what is open is new to it; a change while the tab is closed waits for it to open.
  useEffect(() => {
    if (!active) return
    if (loadedFor.current !== source.currentKey()) void open()
  }, [active, open, source])

  useEffect(() => {
    if (!source.onChanged) return
    return source.onChanged(() => {
      loadedFor.current = null
      if (activeRef.current) void open()
      else run.current++
    })
  }, [source, open])

  /**
   * Cancel and Discard draft are one action: leave the archive flow and clear its draft (and what was read from the
   * email), so the next time Archive opens it starts again at Choose folder.
   */
  function leave() {
    const hadDraft = hasDraft
    if (draftScope.current) clearDraft(draftScope.current)
    if (target) forms.current.delete(target.key)
    run.current++
    loadedFor.current = null
    baseline.current = null
    setHasDraft(false)
    setDraftSaved(false)
    logStep('Save', 'Archive cancelled: the draft was cleared')
    if (hadDraft) onToast('Draft discarded')
    onLeave()
  }

  const linked = target?.linked ?? null

  /** "New version" keeps the EZOFIS document's repository, folder and name. */
  async function chooseSaveAs(kind: SaveAs) {
    setSaveAs(kind)
    if (kind !== 'version' || !linked || !target) return
    try {
      if (repoId !== linked.repositoryId) await loadRepository(linked.repositoryId, target)
      else if (structure) setValues((cur) => ({ ...cur, ...folderFieldValues(structure, source.initialValues(target, fields, repoId)) }))
    } catch (e) {
      logIssue('Save', 'Could not load the repository of the EZOFIS document', e)
      onToast(errorText(e, "Couldn't load the repository of this document. Please try again."))
    }
  }

  const asVersion = saveAs === 'version' && !!linked && repoId === linked.repositoryId
  const missing = missingRequired(fields, values)
  /** The organisation has no repository for this person: nothing can be uploaded. */
  const noRepos = phase !== 'loading' && phase !== 'none' && repos.length === 0
  // Many attachments: 5 at a time instead of a scrolling box.
  const pagedEntries = usePaged(entries, 5)
  const selected = entries.filter((e) => e.on && !e.unavailable)
  const ready = fields.filter((f) => (values[f.name] ?? '').trim()).length

  async function save() {
    if (!target) return
    const item = target
    // Guide §6.7: every problem in one toast, focus on the first.
    const problems = [
      ...(!selected.length ? [{ label: 'What to save', focus: () => document.querySelector<HTMLInputElement>('.items input:not(:disabled)')?.focus() }] : []),
      ...(!repoId ? [{ label: 'Folder', focus: () => focusField('folder') }] : []),
      ...missing.map((f) => ({ label: f.label, focus: () => focusField(f.name) })),
    ]
    if (problems.length) {
      logStep('Save', `Not saved yet: ${problems.length} thing(s) to fill`, problems.map((p) => p.label))
      setShowErr(true)
      problems[0]!.focus()
      onToast(`Please fill: ${problems.map((p) => p.label).join(', ')}`)
      return
    }

    setPhase('saving')
    setProgress({ done: 0, total: selected.length })
    logStep('Save', `Saving ${selected.length} file(s)${asVersion ? ' as a new version' : ''}`)
    const repositoryName = repos.find((r) => r.id === repoId)?.name ?? ''
    const result: Outcome = { repositoryId: repoId, repositoryName, saved: [], failed: [], values: { ...values } }
    // The email first, so its attachments can be linked to it. Attachments keep their own names; the email is named from
    // the repository's naming configuration (else date + subject, made free in the folder).
    const folder = folderFieldValues(structure, values)
    const used: string[] = linked && !asVersion ? [linked.fileName] : []
    const mark = (key: string, status: SaveEntry['status']) => setEntries((list) => list.map((x) => (x.key === key ? { ...x, status } : x)))
    setEntries((list) => list.map((x) => ({ ...x, status: selected.some((s) => s.key === x.key) ? 'waiting' : undefined })))
    const ordered = [...selected].sort((a, b) => Number(!!b.primary) - Number(!!a.primary))
    for (const entry of ordered) {
      mark(entry.key, 'saving')
      const wanted = source.fileName(item, entry, fields, values)
      const name = asVersion ? linked!.fileName || wanted.name : wanted.unique ? await freeFileName(repoId, folder, wanted.name, used) : wanted.name
      used.push(name)
      try {
        const blob = await source.content(item, entry)
        const saved = await uploadToRepository(repoId, blob, name, values)
        result.saved.push({ key: entry.key, name: saved.fileName || name, itemId: saved.itemId, primary: !!entry.primary, version: saved.fileVersion })
        mark(entry.key, 'done')
        logStep('Save', `Saved ${saved.fileName || name} (version ${saved.fileVersion})`)
      } catch (e) {
        logIssue('Save', `Could not save ${name}`, e)
        result.failed.push({ key: entry.key, name, error: errorText(e, 'Could not save.') })
        mark(entry.key, 'failed')
      }
      setProgress((p) => ({ ...p, done: p.done + 1 }))
    }

    const primary = result.saved.find((s) => s.primary)
    const others = result.saved.filter((s) => !s.primary).map((s) => s.itemId)
    if (primary && others.length) {
      await linkRelated(repoId, primary.itemId, others).catch((e: unknown) => {
        logIssue('Save', 'Saved, but linking the attachments to the email failed', e)
        onToast("Saved, but the attachments couldn't be linked to the email in EZOFIS.")
      })
    }
    result.folder = [repositoryName, ...(structure ? valuesToFolderPath(structure, values) : [])].join(' › ')
    result.type = typeOf(values)
    if (result.saved.length) {
      source.afterSave(item, result, tenantId)
      forms.current.delete(item.key)
      if (draftScope.current) clearDraft(draftScope.current)
      setHasDraft(false)
      setDraftSaved(false)
    }
    setOutcome(result)
    setPhase(result.saved.length ? 'done' : 'fields')
    const first = primary ?? result.saved[0]
    if (first) {
      getItemStatus(repoId, first.itemId)
        .then((status) => status && setOutcome((o) => (o ? { ...o, status } : o)))
        .catch(() => undefined)
    }
    if (!result.saved.length) {
      onToast(`Nothing was uploaded: ${result.failed[0]?.error ?? 'please try again.'}`)
      return
    }
    if (after !== 'none') openWorkflowFor(after, result)
  }

  /** Saves one file that failed, on its own, into the same folder, and links it to the saved email. */
  async function retryFile(key: string) {
    const entry = entries.find((e) => e.key === key)
    const failed = outcome?.failed.find((f) => f.key === key)
    if (!outcome || !target || !entry || !failed) return
    setRetrying(key)
    try {
      const again = source.fileName(target, entry, fields, outcome.values)
      const name = again.unique
        ? await freeFileName(outcome.repositoryId, folderFieldValues(structure, outcome.values), again.name, outcome.saved.map((x) => x.name))
        : again.name
      const saved = await uploadToRepository(outcome.repositoryId, await source.content(target, entry), name, outcome.values)
      const done = { key, name: saved.fileName || name, itemId: saved.itemId, primary: !!entry.primary, version: saved.fileVersion }
      const primary = done.primary ? done : outcome.saved.find((x) => x.primary)
      const others = done.primary ? outcome.saved.filter((x) => !x.primary).map((x) => x.itemId) : [done.itemId]
      if (primary && others.length) await linkRelated(outcome.repositoryId, primary.itemId, others).catch(() => undefined)
      const next = { ...outcome, saved: [...outcome.saved, done], failed: outcome.failed.filter((f) => f.key !== key) }
      setOutcome(next)
      source.afterSave(target, next, tenantId)
      onToast(`${done.name} uploaded`)
    } catch (e) {
      logIssue('Save', `Retry: could not save ${failed.name}`, e)
      const error = errorText(e, 'Could not save.')
      setOutcome((o) => (o ? { ...o, failed: o.failed.map((f) => (f.key === key ? { ...f, error } : f)) } : o))
      onToast(`${failed.name} was not uploaded: ${error}`)
    } finally {
      setRetrying(null)
    }
  }

  function workflowTarget(result: Outcome, item: T): WorkflowTarget {
    const n = result.saved.filter((x) => !x.primary).length
    const hasPrimary = result.saved.some((x) => x.primary)
    return {
      label: hasPrimary ? item.title + (n ? ` (+${n} attachment${n > 1 ? 's' : ''})` : '') : (result.saved[0]?.name ?? item.title),
      isEmail: hasPrimary,
      documents: [...result.saved].sort((a, b) => Number(b.primary) - Number(a.primary)).map((x) => ({ repositoryId: result.repositoryId, itemId: x.itemId, fileName: x.name })),
      known: { ...result.values, ...source.workflowKnown(item) },
    }
  }

  function openWorkflowFor(kind: 'start' | 'link', result: Outcome | null = outcome) {
    if (!result || !target) return
    const item = target
    onWorkflow(kind, workflowTarget(result, item), (summary) => {
      setOutcome((o) => (o ? { ...o, workflow: summary } : o))
      source.afterWorkflow?.(item, summary, tenantId)
    })
  }

  function openSaved() {
    const first = outcome?.saved.find((s) => s.primary) ?? outcome?.saved[0]
    if (!outcome || !first) return
    const params = new URLSearchParams({ repositoryId: outcome.repositoryId, itemId: first.itemId, itemName: first.name })
    openInBrowser(`${config.webBaseUrl}/folders?${params.toString()}`)
  }

  /* ---------- views ---------- */

  const Noun = source.noun[0]!.toUpperCase() + source.noun.slice(1)

  if (phase === 'none') {
    return (
      <div className="pbody">
        <div className="empty">{source.noTarget}</div>
      </div>
    )
  }

  const card = target && (
    <div className="filec">
      <span className={target.tone}>
        <Icon name={target.icon} size={20} stroke={1.8} />
      </span>
      <div style={{ minWidth: 0 }}>
        <div className="filec-title">{target.title}</div>
        <div className="meta">{target.meta}</div>
      </div>
    </div>
  )

  if (phase === 'loading' || (!target && phase !== 'done' && !loadError)) {
    return (
      <div className="pbody">
        {card}
        <Loading text="Loading your repositories…" />
      </div>
    )
  }

  const folderSheet = folderOpen && (
    <FolderSheet
      repos={repos}
      current={{ repositoryId: repoId, path: structure ? valuesToFolderPath(structure, values) : [] }}
      onSelect={(choice) => void chooseFolder(choice)}
      onClose={() => setFolderOpen(false)}
      onToast={onToast}
    />
  )

  if (phase === 'folder') {
    return (
      <div className="pbody">
        {card}
        <div className="state">
          <span className="state-ic" aria-hidden="true">
            <Icon name="folder" size={20} />
          </span>
          <span className="state-text">Choose the folder to archive this {source.noun} in. Its fields are then filled in from the {source.noun}{source.noun === 'email' ? ' and the attachments you save' : ''}.</span>
          <button className="btn pri" onClick={() => setFolderOpen(true)}>
            <Icon name="folder" size={16} />
            Choose folder
          </button>
        </div>
        {folderSheet}
      </div>
    )
  }

  if (phase === 'extracting') {
    return <Analysis sub="Extracting fields…" card={card} title={`${Noun} details`} reading="Extracting fields…" overlay="Extracting fields…" steps={false} />
  }

  if (loadError && phase === 'fields') {
    return (
      <div className="pbody">
        {card}
        <ErrorState message={loadError} onRetry={() => void open(true)} />
      </div>
    )
  }

  if (phase === 'done' && outcome) {
    return (
      <DocumentDetails
        outcome={outcome}
        retrying={retrying}
        onRetry={(key) => void retryFile(key)}
        onOpen={openSaved}
        onStart={() => openWorkflowFor('start')}
        onLink={() => openWorkflowFor('link')}
        saveAgainLabel={source.saveAgainLabel}
        onAnotherFolder={() => void open(true)}
      />
    )
  }

  // Fields (and saving, which keeps the form visible with progress on the button).
  const saving = phase === 'saving'
  const saveLabel = saving ? (progress.total > 1 ? `Uploading ${Math.min(progress.done + 1, progress.total)} of ${progress.total}…` : 'Uploading…') : 'Upload'
  const record = target?.record

  return (
    <>
      <div className="pbody">
        <div className="ch">
          <span className="ic">
            <Icon name="spark" size={18} />
          </span>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="ch-title">{Noun} details</div>
            <div className="meta">
              {ready} of {fields.length} fields ready · {selected.length} item{selected.length === 1 ? '' : 's'}
            </div>
          </div>
          <button className="btn pri" onClick={() => void save()} disabled={saving || noRepos} title={noRepos ? 'No repository is available to upload to' : undefined}>
            <Icon name="upload" size={16} />
            Upload
          </button>
        </div>

        <form className="save-form" onSubmit={(e) => e.preventDefault()} noValidate>
          {record && (
            <Notice>
              Already uploaded to {record.repositoryName} on {new Date(record.at).toLocaleDateString()}. Uploading again adds another copy.
            </Notice>
          )}
          {note && <Notice>{note}</Notice>}
          {missing.length > 0 || !selected.length ? (
            <Notice alert={showErr}>
              {!selected.length && !missing.length ? 'Select at least one item to save.' : `${missing.length} required field${missing.length > 1 ? 's need' : ' needs'} to be filled.`}
            </Notice>
          ) : repoId ? (
            <ReadyBanner>All required fields are filled. Ready to save.</ReadyBanner>
          ) : null}

          <div className="fld">
            <div className="lbl lrow">
              <span>
                What to save <span className="req">*</span>
              </span>
              <span className="muted">
                {selected.length} of {entries.length} selected
              </span>
            </div>
            {entries.length > 3 && (
              <div className="selall">
                <button type="button" className="clr" disabled={saving || entries.every((e) => e.unavailable || e.on)} onClick={() => setEntries((list) => list.map((x) => ({ ...x, on: true })))}>
                  Select all
                </button>
                <button type="button" className="clr" disabled={saving || !selected.length} onClick={() => setEntries((list) => list.map((x) => ({ ...x, on: false })))}>
                  Clear
                </button>
              </div>
            )}
            <div className="items">
              {pagedEntries.shown.map((it, i) => {
                const idx = pagedEntries.offset + i
                return (
                <label key={it.key} className={`item ${it.unavailable ? 'off' : ''}`} title={it.unavailable ?? it.name}>
                  <input
                    type="checkbox"
                    checked={it.on && !it.unavailable}
                    disabled={!!it.unavailable || saving}
                    onChange={(e) => setEntries((list) => list.map((x, j) => (j === idx ? { ...x, on: e.target.checked } : x)))}
                  />
                  <span className={it.primary ? 'blu' : source.noun === 'email' ? 'red' : 'v'}>
                    <Icon name={it.icon} size={16} stroke={1.8} />
                  </span>
                  <span className="nm">{it.name}</span>
                  {saving && it.status ? (
                    <span className={`ist ${it.status}`} aria-label={STATUS_TEXT[it.status]} title={STATUS_TEXT[it.status]}>
                      {it.status === 'saving' ? <span className="spin sm" /> : it.status === 'done' ? <Icon name="check" size={14} stroke={2.6} /> : it.status === 'failed' ? <Icon name="info" size={14} /> : null}
                    </span>
                  ) : (
                    <span className="sz">{it.unavailable ?? (it.size ? sizeLabel(it.size) : '')}</span>
                  )}
                </label>
                )
              })}
            </div>
            {pagedEntries.pager}
          </div>

          <FolderField
            repos={repos}
            repoId={repoId}
            structure={structure}
            values={values}
            ai={aiFolder}
            disabled={saving}
            locked={asVersion}
            title={asVersion ? 'A new version stays in the folder of the existing file.' : undefined}
            onChoose={(c) => void chooseFolder(c)}
            onToast={onToast}
          />

          <FieldInputs
            fields={fields}
            values={values}
            aiFilled={aiFilled}
            disabled={saving}
            onChange={(name, v) => setValues((cur) => ({ ...cur, [name]: v }))}
            locked={asVersion && structure ? new Set(structure.folderFields.map((f) => f.name)) : undefined}
          />

          {linked && (
            <div className="fld">
              <label className="lbl" htmlFor="sf-saveas">
                Save as
              </label>
              <Select
                id="sf-saveas"
                value={saveAs}
                options={[
                  { value: 'version', label: saveAsLabel('version', linked.version) },
                  { value: 'separate', label: saveAsLabel('separate', linked.version) },
                ]}
                disabled={saving}
                onChange={(v) => void chooseSaveAs(v as SaveAs)}
              />
              <p className="fine" style={{ marginTop: 6 }}>
                {saveAs === 'version'
                  ? `${linked.fileName || 'The existing file'} is at v${Math.max(linked.version, 1)}${linked.savedBy ? `, saved last by ${linked.savedBy}` : ''}. EZOFIS does not lock files, so check nobody else is changing it.`
                  : 'Saved under its own name, next to the existing file.'}
              </p>
            </div>
          )}

          <AfterSaving value={after} disabled={saving} onChange={setAfter} />
        </form>
      </div>
      {(hasDraft || draftSaved) && (
        <div className="draftbar">
          <span role="status" aria-live="polite">
            {draftSaved ? (
              <>
                <Icon name="check" size={13} stroke={2.4} />
                Draft saved
              </>
            ) : (
              'Your changes are kept as a draft'
            )}
          </span>
          <button className="clr" onClick={leave} disabled={saving}>
            Discard draft
          </button>
        </div>
      )}
      <div className="pfoot">
        <button className="btn full" onClick={leave} disabled={saving}>
          Cancel
        </button>
        <button className="btn pri full" onClick={() => void save()} disabled={saving || noRepos} title={noRepos ? 'No repository is available to upload to' : undefined}>
          <Icon name="upload" size={16} />
          {saveLabel}
        </button>
      </div>
    </>
  )
}
