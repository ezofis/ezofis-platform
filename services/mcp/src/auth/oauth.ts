/**
 * OAuth browser sign-in (design 4.6). The MCP server is only a resource server: it names the EZOFIS authorization
 * server, takes the client's access token (`ezo_…`) and hands it to the EZOFIS API in `X-Mcp-Access-Token` with the
 * attestation. It never validates tokens itself, and never sends one in `Authorization`. Off by default.
 */
export interface OAuthSettings {
  /** The authorization server (the web app's public origin). */
  issuer: string;
  /** This MCP server as tokens are bound to it, e.g. https://mcp.ezofis.com/mcp. */
  resource: string;
}

export const ACCESS_PREFIX = 'ezo_';

export const isAccessToken = (credential: string): boolean => credential.startsWith(ACCESS_PREFIX);

function publicUrl(value: string | undefined): URL | null {
  try {
    const url = new URL((value ?? '').trim());
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) return null;
    return url.hash || url.search || url.username ? null : url;
  } catch {
    return null;
  }
}

/** Null unless `Mcp__OAuth__Enabled` is true and both addresses are usable (the same rules as the API). */
export function oauthSettings(env: NodeJS.ProcessEnv): OAuthSettings | null {
  if (!['1', 'true', 'yes', 'on'].includes((env['Mcp__OAuth__Enabled'] ?? '').trim().toLowerCase())) return null;
  const issuer = publicUrl(env['Mcp__OAuth__Issuer']);
  const resource = publicUrl(env['Mcp__OAuth__Resource']);
  if (!issuer || issuer.pathname !== '/' || !resource) return null;
  return { issuer: issuer.origin, resource: resource.href.replace(/\/+$/, '') };
}

const WELL_KNOWN = '/.well-known/oauth-protected-resource';

export const METADATA_PATHS = [WELL_KNOWN, `${WELL_KNOWN}/mcp`];

/** RFC 9728 protected resource metadata. */
export function resourceMetadata(oauth: OAuthSettings) {
  return {
    resource: oauth.resource,
    authorization_servers: [oauth.issuer],
    scopes_supported: ['mcp-read', 'mcp'],
    bearer_methods_supported: ['header'],
    resource_name: 'EZOFIS',
  };
}

/** The `WWW-Authenticate` value of a 401. With OAuth off it is the same as for keys alone. */
export function challenge(oauth: OAuthSettings | null, invalidToken = false): string {
  const parts = ['Bearer realm="ezofis-mcp"'];
  if (invalidToken) parts.push('error="invalid_token"');
  if (oauth) {
    const url = new URL(oauth.resource);
    const suffix = url.pathname === '/' ? '' : url.pathname;
    parts.push(`resource_metadata="${url.origin}${WELL_KNOWN}${suffix}"`);
  }
  return parts.join(', ');
}
