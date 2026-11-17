import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  agentChecksApi,
  type CheckIssue,
  type CheckSaveResult,
  ChecksConflictError,
  ChecksValidationError,
  type CheckView,
} from '@/api/v6/agentChecks'
import { checkProblems, checksDirty } from '../utils/agentChecksModel'
import { agentBuilderKeys } from './useAgentBuilder'
import { agentDraftKey } from './useAgentDraftEditor'

export const agentChecksKey = (slug: string) =>
  ['agent-builder', 'checks', slug] as const

export type AgentChecksEditor = ReturnType<typeof useAgentChecks>

export type ChecksSaveState =
  | { issues: CheckIssue[]; kind: 'invalid' }
  | { kind: 'conflict' }
  | { kind: 'error' }
  | { kind: 'idle' }
  | { kind: 'saved'; result: CheckSaveResult }
  | { kind: 'saving' }

/**
 * Working copy of the agent's checks. Edits stay local until Save, which
 * creates a new version of the agent (live at once unless the tenant uses the
 * evaluation gate), like the Instruction and Skill sections.
 */
export default function useAgentChecks(slug: string, enabled = true) {
  const client = useQueryClient()
  const query = useQuery({
    enabled: Boolean(slug) && enabled,
    queryKey: agentChecksKey(slug),
    retry: false,
    staleTime: 0,
    queryFn: () => agentChecksApi.editor(slug),
  })
  const server = query.data
  const [work, setWork] = useState<CheckView[] | null>(null)
  const [save, setSave] = useState<ChecksSaveState>({ kind: 'idle' })

  useEffect(() => {
    if (!server) return
    setWork((prev) =>
      prev && checksDirty(prev, server.checks) ? prev : server.checks,
    )
  }, [server])

  useEffect(() => {
    setWork(null)
    setSave({ kind: 'idle' })
  }, [slug])

  const base = server?.checks ?? null
  const checks = work ?? base
  const dirty = Boolean(work && base && checksDirty(work, base))
  const problems = useMemo(() => (work ? checkProblems(work) : []), [work])

  const edit = useCallback(
    (patch: (prev: CheckView[]) => CheckView[]) =>
      setWork((prev) => (prev ? patch(prev) : prev)),
    [],
  )

  const reload = useCallback(async () => {
    setWork(null)
    setSave({ kind: 'idle' })
    await client.invalidateQueries({ queryKey: agentChecksKey(slug) })
  }, [client, slug])

  const saveNow = useCallback(
    async (note?: string) => {
      if (!server || !work || problems.length > 0) return null
      setSave({ kind: 'saving' })
      try {
        const result = await agentChecksApi.save(slug, server.etag, work, note)
        setSave({ kind: 'saved', result })
        setWork(null)
        await client.invalidateQueries({ queryKey: agentChecksKey(slug) })
        await client.invalidateQueries({ queryKey: agentDraftKey(slug) })
        await client.invalidateQueries({
          queryKey: agentBuilderKeys.versions(slug),
        })
        return result
      } catch (error) {
        if (error instanceof ChecksConflictError) setSave({ kind: 'conflict' })
        else if (error instanceof ChecksValidationError)
          setSave({ issues: error.issues, kind: 'invalid' })
        else setSave({ kind: 'error' })
        return null
      }
    },
    [client, problems.length, server, slug, work],
  )

  return {
    checks,
    dirty,
    edit,
    isError: query.isError,
    isLoading: query.isLoading,
    problems,
    reload,
    save,
    saveNow,
    server,
  }
}
