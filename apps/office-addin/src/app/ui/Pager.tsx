import { useEffect, useState } from 'react'

import { Icon } from './icons'

// Long lists are shown a page at a time instead of in a scrolling box (the add-in has no inner scrollbars).

/** The page of `items` to show, and the pager under it (nothing when everything fits on one page). */
export function usePaged<T>(items: T[], size: number) {
  const pages = Math.max(1, Math.ceil(items.length / size))
  const [page, setPage] = useState(0)
  // A shorter list (items removed, another email) never leaves the page past its end.
  useEffect(() => setPage((p) => Math.min(p, pages - 1)), [pages])
  const current = Math.min(page, pages - 1)
  return {
    shown: items.slice(current * size, current * size + size),
    offset: current * size,
    pager: pages > 1 ? <Pager page={current} pages={pages} total={items.length} size={size} onPage={setPage} /> : null,
  }
}

function Pager({ page, pages, total, size, onPage }: { page: number; pages: number; total: number; size: number; onPage: (p: number) => void }) {
  const from = page * size + 1
  const to = Math.min(total, from + size - 1)
  return (
    <nav className="pager" aria-label="Pages">
      <button type="button" className="ibtn" aria-label="Previous page" disabled={page === 0} onClick={() => onPage(page - 1)}>
        <span className="flip">
          <Icon name="chev" size={16} />
        </span>
      </button>
      <span>
        {from}–{to} of {total}
      </span>
      <button type="button" className="ibtn" aria-label="Next page" disabled={page >= pages - 1} onClick={() => onPage(page + 1)}>
        <Icon name="chev" size={16} />
      </button>
    </nav>
  )
}
