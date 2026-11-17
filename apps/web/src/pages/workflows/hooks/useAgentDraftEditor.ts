import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  AgentConflictError,
  type AgentDraft,
  agentDraftApi,
  type AgentDraftContent,
  type AgentSaveIssue,
  type AgentSaveResult,
  AgentValidationError,
} from '@/api/v6/agentDraft'
import { draftProblems, isDirty } from '../utils/agentDraftModel'
import { agentBuilderKeys } from './useAgentBuilder'

export const agentDraftKey = (slug: string) =>
  ['agent-builder', 'draft', slug] as const

export type SaveState =
  | { kind: 'idle' }
  | { kind: 'saving' }
  | { kind: 'saved'; result: AgentSaveResult }
  | { kind: 'conflict' }
  | { issues: AgentSaveIssue[]; kind: 'invalid' }
  | { kind: 'error' }

const toContent = (d: AgentDraft): AgentDraftContent => ({
  instructions: d.instructions,
  rules: d.rules,
  skills: d.skills,
})

export type AgentDraftEditor = ReturnType<typeof useAgentDraftEditor>

/**
 * Working copy of one agent's instruction, skills and rules, with save.
 * Edits stay local until Save; a save creates a new version of the agent
 * (live at once, or a draft when the tenant has the evaluation gate).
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

  const reload = useCallback(async () => {
    setWork(null)
    setSave({ kind: 'idle' })
    await client.invalidateQueries({ queryKey: agentDraftKey(slug) })
  }, [client, slug])

  const commit = useCallback(
    async (run: () => Promise<AgentSaveResult>) => {
      setSave({ kind: 'saving' })
      try {
        const result = await run()
        setSave({ kind: 'saved', result })
        setWork(null)
        await client.invalidateQueries({ queryKey: agentDraftKey(slug) })
        await client.invalidateQueries({
          queryKey: agentBuilderKeys.versions(slug),
        })
        return result
      } catch (error) {
        if (error instanceof AgentConflictError) setSave({ kind: 'conflict' })
        else if (error instanceof AgentValidationError)
          setSave({ issues: error.issues, kind: 'invalid' })
        else setSave({ kind: 'error' })
        return null
      }
    },
    [client, slug],
  )

  const saveNow = useCallback(async () => {
    if (!server || !work || problems.length > 0) return null
    return commit(() => agentDraftApi.save(slug, server.etag, work))
  }, [commit, problems.length, server, slug, work])

  const rollbackTo = useCallback(
    (versionId: string) =>
      commit(() => agentDraftApi.rollback(slug, versionId)),
    [commit, slug],
  )

  return {
    content: work ?? base,
    dirty,
    edit,
    isError: query.isError,
    isLoading: query.isLoading,
    problems,
    reload,
    rollbackTo,
    save,
    saveNow,
    server,
  }
}
