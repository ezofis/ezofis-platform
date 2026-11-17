import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useState } from 'react'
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
import { draftProblems, isDirty } from '../utils/agentDraftModel'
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

  // A fresh server copy replaces the working copy only when nothing is being edited.
  useEffect(() => {
    if (!server) return
    setWork((prev) =>
      prev && isDirty(prev, toContent(server)) ? prev : toContent(server),
    )
  }, [server])

  useEffect(() => {
    setWork(null)
    setSave({ kind: 'idle' })
  }, [slug])

  const base = useMemo(() => (server ? toContent(server) : null), [server])
  const dirty = Boolean(work && base && isDirty(work, base))
  const problems = useMemo(() => (work ? draftProblems(work) : []), [work])

  const edit = useCallback(
    (patch: (prev: AgentDraftContent) => AgentDraftContent) =>
      setWork((prev) => (prev ? patch(prev) : prev)),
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
    setSave({ kind: 'saved', result: last })
    setWork(null)
    await refresh()
    return last
  }, [base, fail, problems.length, refresh, server, slug, work])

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
        setSave({ kind: 'saved', result })
        setWork(null)
        await refresh()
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
    saveNow,
    server,
    retry: () => void query.refetch(),
  }
}
