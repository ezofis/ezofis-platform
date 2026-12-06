import { useQuery } from '@tanstack/react-query'

/**
 * The MCP server address of this site, when browser sign-in (OAuth) is on.
 * It comes from the OAuth metadata, which answers 404 while OAuth is off.
 */
const fetchSignInUrl = async (): Promise<null | string> => {
  try {
    const response = await fetch('/.well-known/oauth-authorization-server')
    if (!response.ok) return null
    const metadata = (await response.json()) as {
      protected_resources?: unknown
    }
    const list = metadata.protected_resources
    const url: unknown = Array.isArray(list) ? list[0] : null
    return typeof url === 'string' && url ? url : null
  } catch {
    return null
  }
}

export default function useMcpSignInUrl() {
  return useQuery({
    queryFn: fetchSignInUrl,
    queryKey: ['mcp', 'sign-in-url'],
    retry: false,
    staleTime: 5 * 60 * 1000,
  }).data
}
