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

/** The address clients read to find the sign-in (RFC 9728). */
export function metadataUrl(oauth: OAuthSettings): string {
  const url = new URL(oauth.resource);
  return `${url.origin}${WELL_KNOWN}${url.pathname === '/' ? '' : url.pathname}`;
}

/**
 * What a 401 says when browser sign-in is on. Coding agents often read only this text, not the `WWW-Authenticate`
 * header, so it leads with sign-in and names the key as the second way. `expired` is for a token or key that was sent
 * and refused.
 */
export function signInRequired(oauth: OAuthSettings, expired: boolean): { message: string; data: Record<string, unknown> } {
  const lead = expired
    ? 'The sign-in or key sent to EZOFIS is no longer valid.'
    : 'Sign in to EZOFIS to use this server.';
  return {
    message:
      `${lead} Sign in with the browser, no key needed: connect to ${oauth.resource} as a remote MCP server, ` +
      'choose Authenticate or Sign in when your client offers it, and approve in the browser. ' +
      'Tell the person to do that. Only if your client cannot sign in, an EZOFIS MCP key works too: Authorization: Bearer ezm_…',
    data: {
      error: 'authorization_required',
      sign_in: 'oauth',
      server: oauth.resource,
      protected_resource_metadata: metadataUrl(oauth),
      authorization_server: oauth.issuer,
      key_fallback: 'Authorization: Bearer ezm_…',
    },
  };
}

/** The sentence for a key or access token the EZOFIS API refused (401). Unchanged while browser sign-in is off. */
export function refusedCredentialMessage(oauth: OAuthSettings | null, credential: string, original: string): string {
  if (!oauth) return original;
  return isAccessToken(credential)
    ? 'Your EZOFIS sign-in has expired or was revoked. Sign in again: choose Authenticate or Sign in for this server in your client.'
    : `${original} A key is not needed: this server also supports browser sign-in. Remove the saved key, connect to ${oauth.resource} and sign in with EZOFIS.`;
}

/** The `WWW-Authenticate` value of a 401. With OAuth off it is the same as for keys alone. */
export function challenge(oauth: OAuthSettings | null, invalidToken = false): string {
  const parts = ['Bearer realm="ezofis-mcp"'];
  if (invalidToken) parts.push('error="invalid_token"');
  if (oauth) parts.push(`resource_metadata="${metadataUrl(oauth)}"`);
  return parts.join(', ');
}
