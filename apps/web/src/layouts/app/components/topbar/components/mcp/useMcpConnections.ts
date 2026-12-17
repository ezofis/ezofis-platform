import { useQuery } from '@tanstack/react-query'
import { mcpApi, mcpKeys, type McpMyKey, type McpStatus } from '@/api/v6/mcp'
import { oauthApi, type OAuthConnection } from '@/api/v6/oauth'

/** The same key as Settings › MCP › Connected apps, so both share one cache. */
export const OAUTH_CONNECTIONS_KEY = ['oauth-connections']

export interface McpConnection {
  id: string
  kind: 'key' | 'sign-in'
  lastUsedAt: null | string
  name: string
  /** Key access, for keys. */
  scope?: 'mcp' | 'mcp-read'
}

const toList = (
  apps: OAuthConnection[] | undefined,
  keys: McpMyKey[] | undefined,
): McpConnection[] => [
  ...(apps ?? []).map((a) => ({
    id: `app-${a.id}`,
    kind: 'sign-in' as const,
    lastUsedAt: a.lastUsedAt,
    name: a.name,
  })),
  ...(keys ?? [])
    .filter((k) => !k.isExpired)
    .map((k) => ({
      id: `key-${k.id}`,
      kind: 'key' as const,
      lastUsedAt: k.lastUsedAt,
      name: k.name,
      scope: k.scope,
    })),
]

/**
 * The person's own AI tool connections: apps they signed in to (browser sign-in) and their
 * MCP keys that are still valid. Used for the "Connected" tab and the top-bar count.
 */
export default function useMcpConnections(status: McpStatus | undefined) {
  const ready = Boolean(status?.ready)
  const keys = useQuery({
    enabled: ready,
    queryFn: mcpApi.listMyKeys,
    queryKey: mcpKeys.myKeys,
    retry: false,
    staleTime: 60_000,
  })
  const apps = useQuery({
    enabled: ready && Boolean(status?.signIn),
    queryFn: oauthApi.listConnections,
    queryKey: OAUTH_CONNECTIONS_KEY,
    retry: false,
    staleTime: 60_000,
  })

  const list = toList(apps.data, keys.data)

  /** Reloads both lists and returns the fresh connections (for "Check connection"). */
  const refetch = async () => {
    const [k, a] = await Promise.all([
      keys.refetch(),
      status?.signIn ? apps.refetch() : Promise.resolve(undefined),
    ])
    return toList(a?.data ?? apps.data, k.data)
  }

  return {
    isLoading: keys.isLoading || apps.isLoading,
    list,
    refetch,
    /** Connections that have called EZOFIS at least once. */
    used: list.filter((c) => c.lastUsedAt),
  }
}
