import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback } from 'react'
import {
  type AgentToolDef,
  agentToolsApi,
  type ConnectedTool,
  connectedToolsApi,
  type ConnectorKind,
  connectorToolsApi,
  type FormulaTool,
  type HttpTool,
  type ToolIssue,
  type ToolSaveResult,
  ToolsConflictError,
  type ToolSettings,
  ToolsValidationError,
} from '@/api/v6/agentTools'
import type { ConnectedPlan } from '../utils/agentConnectedToolsModel'
import { agentBuilderKeys } from './useAgentBuilder'
import { agentDraftKey } from './useAgentDraftEditor'

export const agentToolsKey = (slug: string) =>
  ['agent-builder', 'tools', slug] as const

export type AgentToolsEditor = ReturnType<typeof useAgentTools>

export type ToolSaveOutcome =
  | { issues: ToolIssue[]; kind: 'invalid' }
  | { kind: 'conflict' }
  | { kind: 'error' }
  | { kind: 'saved'; result: ToolSaveResult }

/**
 * The agent's tools: built-in, formula and the kinds that are coming. Saving or deleting
 * a formula tool creates a new version of the agent (live at once unless the tenant uses
 * the evaluation gate), like the Instruction and Checks sections.
 */
export default function useAgentTools(slug: string, enabled = true) {
  const client = useQueryClient()
  const query = useQuery({
    enabled: Boolean(slug) && enabled,
    queryKey: agentToolsKey(slug),
    retry: false,
    staleTime: 0,
    queryFn: () => agentToolsApi.get(slug),
  })

  const refresh = useCallback(async () => {
    await client.invalidateQueries({ queryKey: agentToolsKey(slug) })
    await client.invalidateQueries({ queryKey: agentDraftKey(slug) })
    await client.invalidateQueries({
      queryKey: agentBuilderKeys.versions(slug),
    })
    await client.invalidateQueries({
      queryKey: ['agent-builder', 'checks', slug],
    })
  }, [client, slug])

  const run = useCallback(
    async (
      call: (etag: string) => Promise<ToolSaveResult>,
    ): Promise<ToolSaveOutcome> => {
      const etag = query.data?.etag
      if (!etag) return { kind: 'error' }
      try {
        const result = await call(etag)
        await refresh()
        return { kind: 'saved', result }
      } catch (error) {
        if (error instanceof ToolsConflictError) return { kind: 'conflict' }
        if (error instanceof ToolsValidationError)
          return { issues: error.issues, kind: 'invalid' }
        return { kind: 'error' }
      }
    },
    [query.data?.etag, refresh],
  )

  const save = useCallback(
    (originalName: string, tool: FormulaTool, required: boolean) =>
      run((etag) =>
        agentToolsApi.save(slug, originalName, etag, tool, required),
      ),
    [run, slug],
  )
  const remove = useCallback(
    (name: string) => run((etag) => agentToolsApi.remove(slug, name, etag)),
    [run, slug],
  )
  const test = useCallback(
    (tool: FormulaTool, inputs?: Record<string, unknown>) =>
      agentToolsApi.test(slug, tool, inputs),
    [slug],
  )

  // Web-service and agent tools (P4-6 b, c): same ETag, same outcomes.
  const saveConnector = useCallback(
    (
      kind: ConnectorKind,
      originalName: string,
      tool: AgentToolDef | HttpTool,
      required: boolean,
    ) =>
      run((etag) =>
        connectorToolsApi.save(slug, kind, originalName, etag, tool, required),
      ),
    [run, slug],
  )
  const removeConnector = useCallback(
    (kind: ConnectorKind, name: string) =>
      run((etag) => connectorToolsApi.remove(slug, kind, name, etag)),
    [run, slug],
  )
  const testConnector = useCallback(
    (
      kind: ConnectorKind,
      tool: AgentToolDef | HttpTool,
      inputs?: Record<string, unknown>,
      go?: boolean,
    ) => connectorToolsApi.test(slug, kind, tool, inputs, go),
    [slug],
  )
  // Connected-system tools (QuickBooks, ...): same ETag, same outcomes; never required.
  const saveConnected = useCallback(
    (originalName: string, tool: ConnectedTool) =>
      run((etag) => connectedToolsApi.save(slug, originalName, etag, tool)),
    [run, slug],
  )
  const removeConnected = useCallback(
    (name: string) => run((etag) => connectedToolsApi.remove(slug, name, etag)),
    [run, slug],
  )
  /**
   * One Save of the connected-system form: deletes, then saves, one after the other, each with the version the previous
   * call answered (one tool per master, e.g. QuickBooks for the PO master and the vendor master).
   */
  const saveConnectedPlan = useCallback(
    async (plan: ConnectedPlan): Promise<ToolSaveOutcome> => {
      let etag = query.data?.etag
      if (!etag) return { kind: 'error' }
      let last: ToolSaveResult | undefined
      const next = async (result: ToolSaveResult) => {
        last = result
        etag = result.etag || (await agentToolsApi.get(slug)).etag
      }
      try {
        for (const name of plan.removes)
          await next(await connectedToolsApi.remove(slug, name, etag))
        for (const { originalName, tool } of plan.saves)
          await next(
            await connectedToolsApi.save(slug, originalName, etag, tool),
          )
        await refresh()
        return last ? { kind: 'saved', result: last } : { kind: 'error' }
      } catch (error) {
        await refresh()
        if (error instanceof ToolsConflictError) return { kind: 'conflict' }
        if (error instanceof ToolsValidationError)
          return { issues: error.issues, kind: 'invalid' }
        return { kind: 'error' }
      }
    },
    [query.data?.etag, refresh, slug],
  )
  const testConnected = useCallback(
    (tool: ConnectedTool, value?: string) =>
      connectedToolsApi.test(slug, tool, value),
    [slug],
  )
  /** The tenant switches. False when the person may not change them (needs the manage permission). */
  const saveSettings = useCallback(
    async (body: Partial<ToolSettings>) => {
      try {
        await connectorToolsApi.updateSettings(slug, body)
        await refresh()
        return true
      } catch {
        return false
      }
    },
    [refresh, slug],
  )

  return {
    data: query.data,
    isError: query.isError,
    isLoading: query.isLoading,
    refresh,
    remove,
    removeConnected,
    removeConnector,
    save,
    saveConnected,
    saveConnectedPlan,
    saveConnector,
    saveSettings,
    test,
    testConnected,
    testConnector,
  }
}
