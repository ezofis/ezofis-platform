import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { AgentDraftContent } from '@/api/v6/agentDraft'
import useAgentDraftEditor, {
  agentDraftKey,
  agentHistoryKey,
} from '@/pages/workflows/hooks/useAgentDraftEditor'

/** Pause after the last keystroke before the draft is saved. */
export const AUTOSAVE_DELAY_MS = 1500

const same = (a: AgentDraftContent | null, b: AgentDraftContent | null) =>
  JSON.stringify(a) === JSON.stringify(b)

export type AgentDraftSession = ReturnType<typeof useAgentDraftSession>

/**
 * The one shared draft of an agent for the whole detail page (every tab uses
 * the same working copy), saved automatically after a short pause with the
 * ETag the page read. Everything about versions, gates and conflicts is
 * decided by the server; this hook only decides *when* to send.
 *
 * - A save that fails (network, invalid, conflict) is not retried with the
 *   same text; the next edit or "Retry" sends again.
 * - A 409 conflict stops autosave and refreshes the server copy, while the
 *   person's own text stays in the editor: "keep mine" saves it on top of the
 *   newer version, "use theirs" drops it.
 * - Typing while a save is on its way is kept: the hook puts it back after the
 *   save has refreshed the working copy.
 */
export default function useAgentDraftSession(
  slug: string,
  {
    delayMs = AUTOSAVE_DELAY_MS,
    enabled = true,
    onSaved,
  }: { delayMs?: number; enabled?: boolean; onSaved?: () => void } = {},
) {
  const client = useQueryClient()
  const editor = useAgentDraftEditor(enabled ? slug : '')
  const { content, dirty, problems, save } = editor
  const [reapply, setReapply] = useState<AgentDraftContent | null>(null)
  const failedKey = useRef<string | null>(null)
  const latest = useRef(content)
  latest.current = content
  const saveNowRef = useRef(editor.saveNow)
  saveNowRef.current = editor.saveNow
  const onSavedRef = useRef(onSaved)
  onSavedRef.current = onSaved

  const key = content ? JSON.stringify(content) : ''

  const runSave = useCallback(async () => {
    const sent = latest.current
    failedKey.current = sent ? JSON.stringify(sent) : null
    const result = await saveNowRef.current()
    if (!result) return
    onSavedRef.current?.()
    // Text typed while the save was running would be dropped by the refresh.
    if (latest.current && !same(latest.current, sent))
      setReapply(latest.current)
  }, [])

  // Autosave after a pause, never while saving or in a conflict.
  useEffect(() => {
    if (!enabled || !dirty || problems.length > 0) return
    if (save.kind === 'saving' || save.kind === 'conflict') return
    if (failedKey.current === key && save.kind !== 'saved') return
    const id = setTimeout(() => void runSave(), delayMs)
    return () => clearTimeout(id)
  }, [delayMs, dirty, enabled, key, problems.length, runSave, save.kind])

  // Put back what was typed during a save once the fresh copy is in place.
  useEffect(() => {
    if (!reapply) return
    if (same(content, reapply)) {
      setReapply(null)
      return
    }
    if (save.kind !== 'saving') editor.edit(() => reapply)
  }, [content, editor, reapply, save.kind])

  // A conflict: read the newer version (the working copy is kept) and who saved it.
  useEffect(() => {
    if (save.kind !== 'conflict' || !slug) return
    void client.invalidateQueries({ queryKey: agentDraftKey(slug) })
    void client.invalidateQueries({ queryKey: agentHistoryKey(slug) })
  }, [client, save.kind, slug])

  // Leaving the page with unsaved text asks first (the browser's own prompt).
  const unsaved = dirty || save.kind === 'saving'
  useEffect(() => {
    if (!unsaved) return
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [unsaved])

  const newest = editor.history.reduce<(typeof editor.history)[number] | null>(
    (m, v) => (!m || v.number > m.number ? v : m),
    null,
  )

  return {
    editor,
    /** Who saved the newer version, when the history says so. */
    otherSaver: save.kind === 'conflict' ? newest?.savedBy || null : null,
    /** Save the person's text on top of the newer version. */
    keepMine: () => void runSave(),
    retry: () => void runSave(),
    /** Drop the person's text and show the newer version. */
    useTheirs: () => void editor.reload(),
  }
}
