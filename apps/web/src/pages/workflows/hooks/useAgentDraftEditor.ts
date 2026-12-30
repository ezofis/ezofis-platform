import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AgentConflictError,
  type AgentDraft,
  agentDraftApi,
  type AgentDraftContent,
  type AgentSaveIssue,
  type AgentSaveResult,
  type AgentSection,
  AgentValidationError,
  sectionValue,
} from '@/api/v6/agentDraft'
import { draftProblems } from '../utils/agentDraftModel'
import { agentBuilderKeys } from './useAgentBuilder'

export const agentDraftKey = (slug: string) =>
  ['agent-builder', 'draft', slug] as const
export const agentHistoryKey = (slug: string) =>
  ['agent-builder', 'draft-history', slug] as const

export type SaveState =
  | { kind: 'idle' }
  | { kind: 'saving' }
  | { kind: 'saved'; result: AgentSaveResult }
  | { kind: 'conflict' }
  | { issues: AgentSaveIssue[]; kind: 'invalid' }
  | { kind: 'error' }

const SECTIONS: AgentSection[] = ['instructions', 'skills', 'rules']

const toContent = (d: AgentDraft): AgentDraftContent => ({
  instructions: d.instructions,
  rules: d.rules,
  skills: d.skills,
})

const changedSections = (work: AgentDraftContent, base: AgentDraftContent) =>
  SECTIONS.filter(
    (s) =>
      JSON.stringify(sectionValue(s, work)) !==
      JSON.stringify(sectionValue(s, base)),
  )

export type AgentDraftEditor = ReturnType<typeof useAgentDraftEditor>

/**
 * Working copy of one agent's instruction, skills and rules, with save.
 * Edits stay local until Save. Each changed section is saved in turn with the
 * ETag the previous step returned; the last step decides the message.
 */
export default function useAgentDraftEditor(slug: string) {
  const client = useQueryClient()
  const query = useQuery({
    enabled: Boolean(slug),
    queryKey: agentDraftKey(slug),
    retry: false,
    staleTime: 0,
    queryFn: () => agentDraftApi.getDraft(slug),
  })
  const history = useQuery({
    enabled: Boolean(slug) && query.isSuccess,
    queryKey: agentHistoryKey(slug),
    retry: false,
    staleTime: 0,
    queryFn: () => agentDraftApi.getHistory(slug),
  })
  const server = query.data
  const [work, setWork] = useState<AgentDraftContent | null>(null)
  const [save, setSave] = useState<SaveState>({ kind: 'idle' })

  /** The server text the working copy was last in step with. */
  const synced = useRef<AgentDraftContent | null>(null)

  // The working copy exists only once the person types. A fresh server copy
  // never replaces text that has edits, and leaves identical text untouched so
  // nothing on screen (cursor, open items) moves after a save.
  useEffect(() => {
    if (!server) return
    const next = toContent(server)
    const last = synced.current
    synced.current = next
    setWork((prev) => {
      if (!prev || !changedSections(prev, next).length) return prev
      return last && !changedSections(prev, last).length ? null : prev
    })
  }, [server])

  useEffect(() => {
    setWork(null)
    setSave({ kind: 'idle' })
  }, [slug])

  const base = useMemo(() => (server ? toContent(server) : null), [server])
  const dirty = Boolean(work && base && changedSections(work, base).length)
  const baseRef = useRef(base)
  baseRef.current = base
  const problems = useMemo(() => (work ? draftProblems(work) : []), [work])

  const edit = useCallback(
    (patch: (prev: AgentDraftContent) => AgentDraftContent) =>
      setWork((prev) => {
        const from = prev ?? baseRef.current
        return from ? patch(from) : prev
      }),
    [],
  )

  const refresh = useCallback(async () => {
    await client.invalidateQueries({ queryKey: agentDraftKey(slug) })
    await client.invalidateQueries({ queryKey: agentHistoryKey(slug) })
    await client.invalidateQueries({
      queryKey: agentBuilderKeys.versions(slug),
    })
  }, [client, slug])

  const reload = useCallback(async () => {
    setWork(null)
    setSave({ kind: 'idle' })
    await refresh()
  }, [refresh])

  const fail = useCallback((error: unknown) => {
    if (error instanceof AgentConflictError) setSave({ kind: 'conflict' })
    else if (error instanceof AgentValidationError)
      setSave({ issues: error.issues, kind: 'invalid' })
    else setSave({ kind: 'error' })
  }, [])

  const saveNow = useCallback(async () => {
    if (!server || !work || !base || problems.length > 0) return null
    setSave({ kind: 'saving' })
    let etag = server.etag
    let last: AgentSaveResult | null = null
    try {
      for (const section of changedSections(work, base)) {
        const step = await agentDraftApi.saveSection(
          slug,
          section,
          sectionValue(section, work),
          etag,
        )
        etag = step.etag || etag
        if (!step.unchanged) last = step
      }
    } catch (error) {
      fail(error)
      // Earlier sections may already be saved: show the server's copy next time.
      return null
    }
    if (!last) {
      setSave({ kind: 'idle' })
      return null
    }
    // The working copy stays: it holds anything typed while this was saving.
    synced.current = work
    await refresh()
    setSave({ kind: 'saved', result: last })
    return last
  }, [base, fail, problems.length, refresh, server, slug, work])

  /** Saves the edits into another agent (this workflow's new copy) instead of this one. True when it worked. */
  const saveInto = useCallback(
    async (target: string) => {
      if (!work || problems.length > 0) return false
      setSave({ kind: 'saving' })
      try {
        const draft = await agentDraftApi.getDraft(target)
        let etag = draft.etag
        for (const section of changedSections(work, toContent(draft))) {
          const step = await agentDraftApi.saveSection(
            target,
            section,
            sectionValue(section, work),
            etag,
          )
          etag = step.etag || etag
        }
      } catch (error) {
        fail(error)
        return false
      }
      setSave({ kind: 'idle' })
      return true
    },
    [fail, problems.length, work],
  )

  const rollbackTo = useCallback(
    async (version: number) => {
      if (!server) return null
      setSave({ kind: 'saving' })
      try {
        const result = await agentDraftApi.rollback(
          slug,
          version,
          server.etag,
          server.pendingDraft,
        )
        await refresh()
        setWork(null)
        setSave({ kind: 'saved', result })
        return result
      } catch (error) {
        fail(error)
        return null
      }
    },
    [fail, refresh, server, slug],
  )

  return {
    content: work ?? base,
    dirty,
    edit,
    history: history.data ?? [],
    isError: query.isError,
    isLoading: query.isLoading,
    problems,
    reload,
    rollbackTo,
    save,
    saveInto,
    saveNow,
    server,
    retry: () => void query.refetch(),
  }
}
