import type { Node } from '@xyflow/react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useMemo, useState } from 'react'
import { agentBuilderApi } from '@/api/v6/agentBuilder'
import { agentRunPanelApi, type RunView } from '@/api/v6/agentRunPanel'
import useAgentNode from '../components/agent/useAgentNode'
import useWorkflowStore from '../stores/useWorkflowStore'
import {
  isTerminalStatus,
  parseTicketRef,
  type TicketRef,
  type VersionChoice,
  versionChoices,
} from '../utils/agentRunPanelModel'

/** What was run, kept so "Save as test case" stores exactly it. */
export type RunInput = {
  files: Array<{ blobPath?: string; name: string }>
  message: string
  ticket?: { activityId: string } & TicketRef
}

export type RunInputMode = 'message' | 'ticket'

export const runPanelKeys = {
  history: (slug: string) => ['agent-run-panel', 'history', slug] as const,
  run: (runId: string, detail: string) =>
    ['agent-run-panel', 'run', runId, detail] as const,
  testSets: (slug: string) => ['agent-run-panel', 'test-sets', slug] as const,
}

const POLL_MS = 1500

export type AgentRunPanelState = ReturnType<typeof useAgentRunPanel>

/**
 * State of the Run tab: what to run, which version, the run in view and its trace.
 * The trace is read by polling `GET runs/{id}` every 1.5 s until the run finishes (the API has no stream); the steps are stored as the run
 * goes, so the list grows while it runs. An admin additionally gets the full record once, for the raw detail of each step.
 */
export default function useAgentRunPanel(node: Node, agentSlug?: string) {
  const client = useQueryClient()
  const ctx = useAgentNode(node)
  const { agent } = ctx
  // A step that is not an Agent step (the AP Agent) names the agent to try instead.
  const slug = agentSlug || agent.agentSlug
  const openWorkflowId = useWorkflowStore((s) => s.workflowId)

  const [mode, setMode] = useState<RunInputMode>('message')
  const [message, setMessage] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const [ticketText, setTicketText] = useState('')
  const [choiceKey, setChoiceKey] = useState<VersionChoice['key'] | ''>('')
  const [runId, setRunId] = useState('')
  const [input, setInput] = useState<null | RunInput>(null)
  const [viewing, setViewing] = useState<'history' | 'new'>('new')
  const [starting, setStarting] = useState(false)
  const [startError, setStartError] = useState('')

  const versions = useQuery({
    enabled: Boolean(slug),
    queryKey: ['agent-run-panel', 'versions', slug],
    staleTime: 15_000,
    queryFn: () => agentBuilderApi.listVersions(slug),
  })
  const choices = useMemo(
    () => versionChoices(versions.data ?? []),
    [versions.data],
  )
  const choice = choices.find((c) => c.key === choiceKey) ?? choices[0]

  const ticket = useMemo(
    () => parseTicketRef(ticketText, openWorkflowId),
    [openWorkflowId, ticketText],
  )

  const run = useQuery({
    enabled: Boolean(runId),
    queryKey: runPanelKeys.run(runId, 'summary'),
    queryFn: () => agentRunPanelApi.getRun(runId),
    refetchInterval: (q) => {
      const status = (q.state.data as RunView | undefined)?.status ?? ''
      return status && isTerminalStatus(status) ? false : POLL_MS
    },
  })
  const finished = Boolean(run.data && isTerminalStatus(run.data.status))
  // The full record carries each step's raw request and response. Only a Tenant Admin or EZOFIS staff get it; for anyone else this is refused or
  // `restricted`, and the plain sentences are all there is.
  const full = useQuery({
    enabled: finished && run.data?.restricted === false,
    queryKey: runPanelKeys.run(runId, 'full'),
    retry: false,
    staleTime: Infinity,
    queryFn: () => agentRunPanelApi.getRun(runId, 'full'),
  })

  const view: RunView | undefined = useMemo(() => {
    if (!run.data) return undefined
    if (!full.data) return run.data
    return { ...run.data, steps: full.data.steps }
  }, [full.data, run.data])

  const canStart =
    Boolean(slug && choice) &&
    !starting &&
    (mode === 'message'
      ? message.trim().length > 0 || files.length > 0
      : ticket !== null)

  const start = useCallback(async () => {
    if (!slug || !choice) return
    setStarting(true)
    setStartError('')
    try {
      const overrides = {
        nodeNote: agent.inputs?.nodeNote || undefined,
        ocr: agent.inputs?.ocr === 'off' ? ('off' as const) : undefined,
        validatorSeverity: agent.validatorOverrides,
      }
      let started: { runId: string }
      let used: RunInput
      if (mode === 'ticket' && ticket) {
        started = await agentRunPanelApi.startRun({
          agentNode: agent,
          agentSlug: slug,
          overrides,
          source: { activityId: node.id, kind: 'ticket_readonly', ...ticket },
          versionId: choice.id,
        })
        used = {
          files: [],
          message: '',
          ticket: { activityId: node.id, ...ticket },
        }
      } else {
        const uploaded = files.length
          ? await agentBuilderApi.uploadTestFiles(files)
          : []
        started = await agentRunPanelApi.startRun({
          agentSlug: slug,
          message: message.trim() || undefined,
          overrides,
          source: {
            blobPaths: uploaded.map((f) => f.blobPath),
            kind: message.trim() ? 'message' : 'sample_files',
          },
          versionId: choice.id,
        })
        used = {
          files: uploaded.map((f) => ({ blobPath: f.blobPath, name: f.name })),
          message: message.trim(),
        }
      }
      setInput(used)
      setViewing('new')
      setRunId(started.runId)
      void client.invalidateQueries({ queryKey: runPanelKeys.history(slug) })
    } catch (e) {
      const body = (
        e as { response?: { data?: { detail?: string; error?: string } } }
      )?.response?.data
      setStartError(body?.error || 'start_failed')
      if (body?.detail) setStartError(`${body.error}: ${body.detail}`)
    } finally {
      setStarting(false)
    }
  }, [agent, choice, client, files, message, mode, node.id, slug, ticket])

  /** Open a run from the history: its trace and result, read-only. */
  const open = useCallback((id: string) => {
    setRunId(id)
    setInput(null)
    setViewing('history')
  }, [])

  return {
    agent,
    canStart,
    choice,
    choiceKey: choice?.key ?? '',
    choices,
    files,
    finished,
    input,
    message,
    mode,
    open,
    run,
    runId,
    slug,
    start,
    startError,
    starting,
    ticket,
    ticketText,
    versionsLoading: versions.isLoading,
    /** The agent has no version to run here (not in this organisation's agent builder). */
    versionsMissing:
      versions.isError || (versions.isSuccess && choices.length === 0),
    view,
    viewing,
    setChoiceKey,
    setFiles,
    setMessage,
    setMode,
    setTicketText,
  }
}
