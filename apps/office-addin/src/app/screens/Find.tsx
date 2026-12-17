import { useEffect, useRef, useState } from 'react'

import { ApiError } from '../api/client'
import {
  fileKind,
  getFilterFields,
  hasMorePages,
  itemSummary,
  mergeNewestFirst,
  queryItems,
  runLimited,
  type FilterField,
  type FoundItem,
} from '../api/items'
import { listRepositories, type RepositorySummary } from '../api/repositories'
import { noRepositoriesMessage } from '../auth/organisations'
import type { Session } from '../auth/session'
import { config } from '../config'
import { storageKey } from '../host'
import { openInBrowser } from '../office/browser'
import { Icon, type IconName } from '../ui/icons'
import { FilterBar } from './FindFilters'
import { ErrorState, Loading } from '../ui/States'
import { DOC_DATE, NO_FILTERS, hasFilters as anyFilter, localRanges, matchesRanges, queryParts, type FilterState } from './filterState'
import type { OpenWorkflow, WorkflowTarget } from './WorkflowSheets'
import { logIssue } from '../log'

interface Props {
  session: Session
  onToast: (message: string) => void
  /** "Ask AI about it": hand a question to the Ask AI tab. */
  onAsk: (question: string) => void
  /** Set from outside (an AI source chip) to search for this text. */
  searchRequest?: { id: number; text: string } | null
  /** Start / link a workflow from a result's "…" menu (Word). Outlook leaves it out: workflows start from Save. */
  onWorkflow?: OpenWorkflow
  /** The row menu's Office action: Outlook "Attach to new email", Word "Open in new Office file". */
  officeAction: OfficeAction
}

/** An action that takes an EZOFIS file into the Office app. */
export interface OfficeAction {
  label: string
  icon: IconName
  /** False: the menu item is shown disabled, with `unavailableHint` as its tooltip. */
  available: (item: FoundItem) => boolean
  unavailableHint?: string
  /** Does it; resolves to the confirmation shown in the toast. */
  run: (item: FoundItem) => Promise<string>
}

type Results =
  | { state: 'loading' }
  | {
      state: 'ready'
      items: FoundItem[]
      /** Next page to load per repository (only repositories that still have more). */
      next: Record<string, number>
      total: number
      /** Rows were checked in the add-in (a "contains" filter), so the total is what is shown. */
      checked: boolean
      loadingMore: boolean
    }
  | { state: 'error'; message: string }


const SEARCH_DELAY_MS = 250 // guide §6.4
/** Find searches every repository at once, as in the prototype; the repository chip narrows it. */
export const ALL = '__all'
const ALL_PAGE_SIZE = 10
const repoKey = (tenantId: string) => storageKey(`findRepository.${tenantId}`)

function errorText(e: unknown, fallback: string): string {
  return e instanceof Error && e.message ? e.message : fallback
}


export function Find({ session, onToast, onAsk, searchRequest, onWorkflow, officeAction }: Props) {
  const [repos, setRepos] = useState<RepositorySummary[] | null>(null)
  const [reposError, setReposError] = useState<string | null>(null)
  const [repoId, setRepoId] = useState(() => window.localStorage.getItem(repoKey(session.tenantId)) ?? ALL)
  const [fields, setFields] = useState<FilterField[]>([])
  const [query, setQuery] = useState('')
  const [fstate, setFstate] = useState<FilterState>(NO_FILTERS)
  const [results, setResults] = useState<Results>({ state: 'loading' })
  const [menuFor, setMenuFor] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  /** Bumped by Try again: loads the repositories or runs the search again. */
  const [retry, setRetry] = useState(0)
  const latest = useRef(0)

  const all = repoId === ALL

  useEffect(() => {
    let alive = true
    setReposError(null)
    listRepositories()
      .then((list) => {
        if (!alive) return
        setRepos(list)
        setRepoId((current) => (current === ALL || list.some((r) => r.id === current) ? current : ALL))
      })
      .catch((e: unknown) => {
        logIssue('Find', 'Could not load the repositories', e)
        if (alive) setReposError(errorText(e, "Couldn't load your EZOFIS repositories. Check your connection, then try again."))
      })
    return () => {
      alive = false
    }
  }, [session.tenantId, retry])

  // A new repository: remember it, load its filter fields, drop filters that belonged to the old one.
  useEffect(() => {
    if (!repoId) return
    window.localStorage.setItem(repoKey(session.tenantId), repoId)
    // Field filters belong to the old repository; the document date works everywhere and stays.
    setFstate((f) => ({ values: {}, ranges: f.ranges[DOC_DATE.name] ? { [DOC_DATE.name]: f.ranges[DOC_DATE.name]! } : {} }))
    setFields([])
    // Fields differ between repositories: field filters are only offered for one repository.
    if (repoId === ALL) return
    let alive = true
    getFilterFields(repoId)
      .then((list) => alive && setFields(list))
      .catch((e: unknown) => {
        logIssue('Find', 'Could not load the filter fields; field filters are hidden', e)
        if (alive) setFields([])
      })
    return () => {
      alive = false
    }
  }, [repoId, session.tenantId])

  useEffect(() => {
    if (searchRequest) setQuery(searchRequest.text)
  }, [searchRequest])

  // Ranges on fields other than the document date are checked here on each returned row (the API has no ranges).
  const ranges = localRanges(fstate)
  const checked = ranges.length > 0
  const request = { search: query.trim() || undefined, ...queryParts(fstate) }
  const requestKey = JSON.stringify([repoId, request, ranges, repos?.length ?? 0, retry])

  /** Loads one page per repository in `pages` (repository id → page number). */
  async function fetchPages(pages: Record<string, number>) {
    const ids = Object.keys(pages)
    const nameOf = (id: string) => repos?.find((r) => r.id === id)?.name ?? ''
    const size = all ? ALL_PAGE_SIZE : 25
    const settled = await runLimited(
      ids.map((id) => () => queryItems(id, { ...(all ? { ...request, filters: {} } : request), page: pages[id], pageSize: size })),
      6,
    )
    const lists: FoundItem[][] = []
    const next: Record<string, number> = {}
    let total = 0
    let failures = 0
    settled.forEach((r, i) => {
      const id = ids[i]!
      if (r.status === 'rejected') {
        failures++
        return
      }
      total += r.value.totalCount >= 0 ? r.value.totalCount : r.value.items.length
      if (hasMorePages(r.value)) next[id] = pages[id]! + 1
      lists.push(
        r.value.items
          .map((item) => ({ ...item, repositoryId: id, repositoryName: nameOf(id) }))
          .filter((item) => !checked || matchesRanges(item, ranges, fields)),
      )
    })
    if (failures) logIssue('Find', `${failures} of ${ids.length} repositories could not be searched; results are from the others`)
    if (failures === ids.length && ids.length) {
      const first = settled.find((r) => r.status === 'rejected') as PromiseRejectedResult
      throw first.reason
    }
    return { items: mergeNewestFirst(lists), next, total }
  }

  useEffect(() => {
    if (!repos) return
    const ids = all ? repos.map((r) => r.id) : repoId ? [repoId] : []
    if (!ids.length) return
    const ticket = ++latest.current
    setResults({ state: 'loading' })
    setMenuFor(null)
    const timer = window.setTimeout(() => {
      fetchPages(Object.fromEntries(ids.map((id) => [id, 1])))
        .then(({ items, next, total }) => {
          if (ticket !== latest.current) return
          setResults({ state: 'ready', items, next, total: checked ? items.length : total, checked, loadingMore: false })
        })
        .catch((e: unknown) => {
          logIssue('Find', 'Search failed', e)
          if (ticket === latest.current) setResults({ state: 'error', message: errorText(e, "The search didn't work. Please try again.") })
        })
    }, SEARCH_DELAY_MS)
    return () => window.clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestKey])

  // Close the "…" menu on any click outside it, and on Escape (guide §4.14).
  useEffect(() => {
    if (!menuFor) return
    const close = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest('.menu, [data-menu-button]')) setMenuFor(null)
    }
    const escape = (e: KeyboardEvent) => e.key === 'Escape' && setMenuFor(null)
    document.addEventListener('click', close)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('click', close)
      document.removeEventListener('keydown', escape)
    }
  }, [menuFor])

  function loadMore() {
    if (results.state !== 'ready' || results.loadingMore || !Object.keys(results.next).length) return
    const ticket = latest.current
    setResults({ ...results, loadingMore: true })
    fetchPages(results.next)
      .then(({ items, next }) => {
        if (ticket !== latest.current) return
        setResults((cur) =>
          cur.state === 'ready'
            ? {
                ...cur,
                items: [...cur.items, ...items],
                next,
                total: cur.checked ? cur.items.length + items.length : cur.total,
                loadingMore: false,
              }
            : cur,
        )
      })
      .catch((e: unknown) => {
        setResults((cur) => (cur.state === 'ready' ? { ...cur, loadingMore: false } : cur))
        logIssue('Find', 'Could not load more results', e)
        onToast(errorText(e, "Couldn't load more results. Please try again."))
      })
  }

  function openInEzofis(item: FoundItem) {
    setMenuFor(null)
    const params = new URLSearchParams({ repositoryId: item.repositoryId, itemId: item.id, itemName: item.fileName ?? '' })
    openInBrowser(`${config.webBaseUrl}/folders?${params.toString()}`)
    onToast(`Opening ${item.fileName ?? 'the document'} in EZOFIS`)
  }

  async function runOfficeAction(item: FoundItem) {
    setMenuFor(null)
    if (busy) return
    setBusy(true)
    try {
      onToast(await officeAction.run(item))
    } catch (e) {
      logIssue('Find', `${officeAction.label} failed`, e)
      onToast(e instanceof ApiError || e instanceof Error ? e.message : `${officeAction.label} didn't work. Please try again.`)
    } finally {
      setBusy(false)
    }
  }

  function workflowTarget(item: FoundItem): WorkflowTarget {
    const known: Record<string, string> = {}
    for (const [k, v] of Object.entries(item.fields ?? {})) if (v !== null && v !== undefined && typeof v !== 'object') known[k] = String(v)
    if (item.documentType) known['Document Type'] = item.documentType
    if (item.supplier) known.Supplier = item.supplier
    return {
      label: item.fileName ?? 'Document',
      isEmail: fileKind(item.fileName) === 'mail',
      documents: [{ repositoryId: item.repositoryId, itemId: item.id, fileName: item.fileName ?? 'Document' }],
      known,
    }
  }

  const hasFilters = anyFilter(fstate) || query.trim() !== ''
  const clearAll = () => {
    setQuery('')
    setFstate(NO_FILTERS)
  }

  if (reposError) {
    return (
      <div className="pbody">
        <ErrorState message={reposError} onRetry={() => setRetry((n) => n + 1)} />
      </div>
    )
  }
  if (repos && repos.length === 0) {
    return (
      <div className="pbody">
        <div className="empty">{noRepositoriesMessage(session)}</div>
      </div>
    )
  }

  return (
    <div className="pbody">
      <form className="sbox" role="search" onSubmit={(e) => e.preventDefault()}>
        <span className="v">
          <Icon name="search" size={18} />
        </span>
        <label htmlFor="q" className="sr">
          Search EZOFIS
        </label>
        <input id="q" autoComplete="off" placeholder="Search by name, supplier, PO…" value={query} onChange={(e) => setQuery(e.target.value)} />
      </form>

      {repos && <FilterBar repos={repos} repoId={repoId} onRepo={setRepoId} fields={fields} state={fstate} onChange={setFstate} />}

      <div className="rhead">
        <span>Name</span>
        <span>
          {results.state === 'ready'
            ? `${results.total}${results.checked && Object.keys(results.next).length ? '+' : ''} document${results.total === 1 ? '' : 's'}`
            : ''}
        </span>
      </div>

      {results.state === 'loading' && <Loading text={repos ? 'Searching…' : 'Loading your repositories…'} />}
      {results.state === 'error' && <ErrorState message={results.message} onRetry={() => setRetry((n) => n + 1)} />}
      {results.state === 'ready' && results.items.length === 0 && (
        <div className="empty">
          No documents match.
          <br />
          {hasFilters && (
            <button className="clr" onClick={clearAll}>
              Clear search and filters
            </button>
          )}
        </div>
      )}
      {results.state === 'ready' &&
        results.items.map((item) => {
          const kind = fileKind(item.fileName)
          const name = item.fileName || 'Untitled document'
          const summary = itemSummary(item, all ? item.repositoryName : '')
          return (
            <div key={`${item.repositoryId}|${item.id}`} className="row">
              <span className={`ficon ${kind}`}>
                <Icon name={kind === 'mail' ? 'mail' : 'file'} size={18} stroke={1.8} />
              </span>
              <div className="rcol">
                <button className="nm" onClick={() => openInEzofis(item)}>
                  {name}
                </button>
                {item.status && (
                  <span>
                    <span className={`pill ${/approved|completed/i.test(item.status) ? 'ok' : /draft/i.test(item.status) ? 'dr' : ''}`}>
                      {item.status}
                    </span>
                  </span>
                )}
                {summary && <span className="meta">{summary}</span>}
              </div>
              <button
                className="ibtn dark"
                data-menu-button
                aria-label="More actions"
                title="More actions"
                aria-expanded={menuFor === `${item.repositoryId}|${item.id}`}
                onClick={() => setMenuFor(menuFor === `${item.repositoryId}|${item.id}` ? null : `${item.repositoryId}|${item.id}`)}
              >
                <Icon name="more" size={18} />
              </button>
              {menuFor === `${item.repositoryId}|${item.id}` && (
                <div className="menu" role="menu">
                  <button className="mi" role="menuitem" onClick={() => openInEzofis(item)}>
                    <span className="v">
                      <Icon name="open" size={16} />
                    </span>
                    Open in EZOFIS
                  </button>
                  <button
                    className="mi"
                    role="menuitem"
                    disabled={!item.hasFilePath || !officeAction.available(item) || busy}
                    title={item.hasFilePath && !officeAction.available(item) ? officeAction.unavailableHint : undefined}
                    onClick={() => void runOfficeAction(item)}
                  >
                    <span className="v">
                      <Icon name={officeAction.icon} size={16} />
                    </span>
                    {officeAction.label}
                  </button>
                  <button
                    className="mi"
                    role="menuitem"
                    onClick={() => {
                      setMenuFor(null)
                      onAsk(`Summarise ${name}`)
                    }}
                  >
                    <span className="v">
                      <Icon name="spark" size={16} />
                    </span>
                    Ask AI about it
                  </button>
                  {onWorkflow && (
                    <>
                    <div className="msep" />
                    <button
                      className="mi"
                      role="menuitem"
                      onClick={() => {
                        setMenuFor(null)
                        onWorkflow?.('start', workflowTarget(item))
                      }}
                    >
                      <span className="v">
                        <Icon name="flow" size={16} />
                      </span>
                      Start workflow request
                    </button>
                    <button
                      className="mi"
                      role="menuitem"
                      onClick={() => {
                        setMenuFor(null)
                        onWorkflow?.('link', workflowTarget(item))
                      }}
                    >
                      <span className="v">
                        <Icon name="flowlink" size={16} />
                      </span>
                      Link to existing workflow
                    </button>
                    </>
                  )}
                </div>
              )}
            </div>
          )
        })}
      {results.state === 'ready' && Object.keys(results.next).length > 0 && (
        <div style={{ padding: '12px 14px' }}>
          <button className="btn full" style={{ width: '100%' }} disabled={results.loadingMore} onClick={loadMore}>
            {results.loadingMore ? 'Loading…' : 'Show more'}
          </button>
        </div>
      )}

    </div>
  )
}
