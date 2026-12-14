import { type RefObject, useEffect } from 'react'

/** Inputs a person can type in (not hidden, disabled or read-only). */
const FIELD =
  'input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([disabled]):not([readonly]), textarea:not([disabled]):not([readonly]), [contenteditable="true"]'

/** How long after the click a new field still counts as the one just added. */
const WAIT_MS = 1000

/**
 * After an "Add …" button in the step panel (Add field, Add row, Add rule, …),
 * what it adds is scrolled into view, and its first field is focused so the
 * person can type straight away. When it adds a chooser instead (Add who:
 * "How should we pick the person?"), a pick in that chooser does the same for
 * the field the pick adds. `addWord` is the translated "Add".
 */
export default function useFocusNewField(
  panelRef: RefObject<HTMLElement | null>,
  addWord: string,
  resetKey: unknown,
) {
  useEffect(() => {
    const panel = panelRef.current
    if (!panel) return
    let stop: (() => void) | undefined
    // The block the last "Add …" added: a click in it (a chooser) counts too.
    let added: HTMLElement | null = null
    const prefix = addWord.trim().toLowerCase()

    const watch = () => {
      stop?.()
      let scrolled = false
      const observer = new MutationObserver((records) => {
        for (const record of records) {
          for (const node of Array.from(record.addedNodes)) {
            if (!(node instanceof HTMLElement)) continue
            const field = node.matches(FIELD)
              ? node
              : node.querySelector<HTMLElement>(FIELD)
            if (field) {
              stop?.()
              added = node
              field.scrollIntoView({ behavior: 'smooth', block: 'center' })
              field.focus({ preventScroll: true })
              return
            }
            // No field (yet): bring what was added into view once.
            if (!scrolled && node.offsetHeight > 0) {
              scrolled = true
              added = node
              node.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
            }
          }
        }
      })
      observer.observe(panel, { childList: true, subtree: true })
      const timer = window.setTimeout(() => stop?.(), WAIT_MS)
      stop = () => {
        observer.disconnect()
        window.clearTimeout(timer)
        stop = undefined
      }
    }

    const onClick = (event: MouseEvent) => {
      const button = (event.target as HTMLElement | null)?.closest('button')
      if (!button || !panel.contains(button)) return
      const label = (
        button.textContent ||
        button.getAttribute('aria-label') ||
        ''
      )
        .replace(/^[\s+]+/, '')
        .toLowerCase()
      const isAdd = !!prefix && label.startsWith(prefix)
      const inChooser = !!added?.isConnected && added.contains(button)
      if (isAdd || inChooser) watch()
      else added = null
    }

    panel.addEventListener('click', onClick)
    return () => {
      panel.removeEventListener('click', onClick)
      stop?.()
    }
  }, [panelRef, addWord, resetKey])
}
