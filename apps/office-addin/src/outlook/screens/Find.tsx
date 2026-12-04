import { useEffect, useRef, useState } from 'react'

import { ApiError } from '../../shared/api/client'
import {
  createDownloadLink,
  hasMorePages,
  itemSummary,
  queryItems,
  type RepositoryItem,
} from '../../shared/api/items'
import { listRepositories, type RepositorySummary } from '../../shared/api/repositories'
import type { Session } from '../../shared/auth/session'
import { newEmailWithAttachment, openInBrowser } from '../../shared/office/mailbox'

interface Props {
  session: Session
  /** Short confirmation shown at the bottom of the pane. */
  onToast: (message: string) => void
}

type Results =
  | { state: 'idle' }
  | { state: 'loading' }
  | { state: 'ready'; items: RepositoryItem[]; page: number; more: boolean; loadingMore: boolean }
  | { state: 'error'; message: string }

const SEARCH_DELAY_MS = 350
const repoKey = (tenantId: string) => `ezofis.outlook.findRepository.${tenantId}`

function message(e: unknown, fallback: string): string {
  return e instanceof ApiError || (e instanceof Error && e.message) ? (e as Error).message : fallback
}

export function Find({ session, onToast }: Props) {
  const [repos, setRepos] = useState<RepositorySummary[] | null>(null)
  const [reposError, setReposError] = useState<string | null>(null)
  const [repoId, setRepoId] = useState<string>(() => window.localStorage.getItem(repoKey(session.tenantId)) ?? '')
  const [search, setSearch] = useState('')
  const [results, setResults] = useState<Results>({ state: 'idle' })
  const [busy, setBusy] = useState<string | null>(null)
  const latest = useRef(0)

  // Repositories the user can see; keep the last one used, else the first.
  useEffect(() => {
    let alive = true
    listRepositories()
      .then((list) => {
        if (!alive) return
        setRepos(list)
        setRepoId((current) => (list.some((r) => r.id === current) ? current : (list[0]?.id ?? '')))
      })
      .catch((e: unknown) => alive && setReposError(message(e, 'Could not load repositories.')))
    return () => {
      alive = false
    }
  }, [session.tenantId])

  useEffect(() => {
    if (repoId) window.localStorage.setItem(repoKey(session.tenantId), repoId)
  }, [repoId, session.tenantId])

  // Search as the user types, after a short pause. Older answers that arrive late are ignored.
  useEffect(() => {
    if (!repoId) return
    const ticket = ++latest.current
    setResults({ state: 'loading' })
    const timer = window.setTimeout(() => {
      queryItems(repoId, { search, page: 1 })
        .then((page) => {
          if (ticket !== latest.current) return
          setResults({ state: 'ready', items: page.items, page: 1, more: hasMorePages(page), loadingMore: false })
        })
        .catch((e: unknown) => ticket === latest.current && setResults({ state: 'error', message: message(e, 'Search failed.') }))
    }, SEARCH_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [repoId, search])

  function loadMore() {
    if (results.state !== 'ready' || results.loadingMore) return
    const ticket = latest.current
    const next = results.page + 1
    setResults({ ...results, loadingMore: true })
    queryItems(repoId, { search, page: next })
      .then((page) => {
        if (ticket !== latest.current) return
        setResults((current) =>
          current.state === 'ready'
            ? { state: 'ready', items: [...current.items, ...page.items], page: next, more: hasMorePages(page), loadingMore: false }
            : current,
        )
      })
      .catch((e: unknown) => {
        if (ticket !== latest.current) return
        setResults((current) => (current.state === 'ready' ? { ...current, loadingMore: false } : current))
        onToast(message(e, 'Could not load more results.'))
      })
  }

  async function act(item: RepositoryItem, action: 'open' | 'attach') {
    if (busy) return
    setBusy(`${item.id}:${action}`)
    try {
      const link = await createDownloadLink(repoId, item.id)
      if (action === 'open') {
        openInBrowser(link.url)
      } else {
        newEmailWithAttachment(item.fileName || link.fileName, link.url)
        onToast(`New email opened with ${item.fileName || link.fileName} attached`)
      }
    } catch (e) {
      onToast(message(e, 'That did not work. Please try again.'))
    } finally {
      setBusy(null)
    }
  }

  if (reposError) {
    return (
      <div className="pad">
        <p className="banner" role="alert">
          {reposError}
        </p>
      </div>
    )
  }
  if (repos && repos.length === 0) {
    return <p className="empty">You don't have access to any repositories yet.</p>
  }

  return (
    <div className="find">
      <div className="pad stack">
        <label className="lbl" htmlFor="repo">
          Repository
        </label>
        <select id="repo" className="inp" value={repoId} disabled={!repos} onChange={(e) => setRepoId(e.target.value)}>
          {!repos && <option>Loading…</option>}
          {repos?.map((repo) => (
            <option key={repo.id} value={repo.id}>
              {repo.name}
            </option>
          ))}
        </select>
        <label className="sr" htmlFor="q">
          Search
        </label>
        <input
          id="q"
          className="inp search"
          type="search"
          autoComplete="off"
          placeholder="Search by name, supplier, PO…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>

      {results.state === 'loading' && <p className="empty">Searching…</p>}
      {results.state === 'error' && (
        <div className="pad">
          <p className="banner" role="alert">
            {results.message}
          </p>
        </div>
      )}
      {results.state === 'ready' && results.items.length === 0 && (
        <p className="empty">{search.trim() ? 'No documents match.' : 'This repository has no documents yet.'}</p>
      )}
      {results.state === 'ready' && results.items.length > 0 && (
        <>
          <ul className="results" aria-label="Documents">
            {results.items.map((item) => {
              const name = item.fileName || 'Untitled document'
              const summary = itemSummary(item)
              return (
                <li key={item.id} className="result">
                  <div className="result-main">
                    <span className="result-name">
                      {name}
                      {item.fileVersion && item.fileVersion > 1 ? <span className="ver"> v{item.fileVersion}</span> : null}
                    </span>
                    {summary && <span className="muted">{summary}</span>}
                    {item.status && <span className="pill">{item.status}</span>}
                  </div>
                  {item.hasFilePath && (
                    <div className="result-acts">
                      <button className="btn small" disabled={busy !== null} onClick={() => void act(item, 'open')}>
                        {busy === `${item.id}:open` ? 'Opening…' : 'Open'}
                      </button>
                      <button className="btn small" disabled={busy !== null} onClick={() => void act(item, 'attach')}>
                        {busy === `${item.id}:attach` ? 'Attaching…' : 'Attach to email'}
                      </button>
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
          {results.more && (
            <div className="pad">
              <button className="btn" style={{ width: '100%' }} disabled={results.loadingMore} onClick={loadMore}>
                {results.loadingMore ? 'Loading…' : 'Show more'}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  )
}
