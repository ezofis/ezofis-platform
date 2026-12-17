import { useState } from 'react'

import type { BrowseStructure, RepositorySummary } from '../api/repositories'
import { Icon } from '../ui/icons'
import { usePaged } from '../ui/Pager'
import { Sheet } from '../ui/Sheet'

export interface FolderChoice {
  repositoryId: string
  repositoryName: string
  /** Always null: the picker lists repositories only (no folders to load); the form's fields name the folders. */
  structure: BrowseStructure | null
  /** Always []: the repository itself. */
  path: string[]
}

interface Props {
  repos: RepositorySummary[]
  /** Where the form points now. */
  current: { repositoryId: string; path: string[] }
  onSelect: (choice: FolderChoice) => void
  onClose: () => void
  onToast: (text: string) => void
}

/**
 * "Choose a folder" in Archive: the repositories only, one radio row each, with a search and pages for a long list. No
 * subfolders and no folder navigation (loading every repository's folders made the picker slow): the folders a file lands
 * in come from the repository's folder fields, which the form fills in from the email and shows for review.
 */
export function FolderSheet({ repos, current, onSelect, onClose, onToast }: Props) {
  const [picked, setPicked] = useState(current.repositoryId)
  const [q, setQ] = useState('')
  const shown = repos.filter((r) => r.name.toLowerCase().includes(q.trim().toLowerCase()))
  const paged = usePaged(shown, 8)

  function choose() {
    const repo = repos.find((r) => r.id === picked)
    if (!repo) {
      onToast('Please choose a repository')
      return
    }
    onSelect({ repositoryId: repo.id, repositoryName: repo.name, structure: null, path: [] })
  }

  return (
    <Sheet
      title="Choose a folder"
      onClose={onClose}
      footer={
        <>
          <button className="btn full" onClick={onClose}>
            Cancel
          </button>
          <button className="btn pri full" onClick={choose} disabled={repos.length === 0}>
            Select
          </button>
        </>
      }
    >
      {repos.length > 6 && (
        <div className="sbox small">
          <span className="v">
            <Icon name="search" size={16} />
          </span>
          <label htmlFor="fsrch" className="sr">
            Search repositories
          </label>
          <input id="fsrch" placeholder="Search repositories…" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
      )}
      {paged.shown.map((r) => (
        <label key={r.id} className="opt">
          <input type="radio" name="fold" checked={picked === r.id} onChange={() => setPicked(r.id)} />
          <span className="v">
            <Icon name="folder" size={16} stroke={1.8} />
          </span>
          <span className="fname">{r.name}</span>
        </label>
      ))}
      {paged.pager}
      {shown.length === 0 && (
        <p className="empty" style={{ padding: 16 }}>
          {repos.length === 0 ? 'No repositories are available for your account in this organisation. Ask your EZOFIS administrator.' : 'No repository matches.'}
        </p>
      )}
    </Sheet>
  )
}
