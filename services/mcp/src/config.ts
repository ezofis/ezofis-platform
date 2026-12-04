import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { oauthSettings, type OAuthSettings } from './auth/oauth.js';

/** Settings of the MCP server (design section 3.4). All come from the environment; nothing is read from files. */
export interface Config {
  port: number;
  /** Address of the EZOFIS API inside the app (sidecar hop), e.g. http://127.0.0.1:5000. */
  apiBase: string;
  /** Public address of the web app, used for links in answers. */
  publicBase: string;
  /** HMAC key of the attestation header and of confirmation tokens. */
  serverSecret: string;
  /** Platform kill switch. When false every /mcp request is refused. */
  enabled: boolean;
  /** Browser origins allowed to call /mcp. Empty: every request with an Origin header is refused. */
  allowedOrigins: string[];
  /** Path of the generated tool catalogue. */
  toolsPath: string;
  /** Per-call API timeout. */
  apiTimeoutMs: number;
  /** Time between status reads in job_wait. */
  pollIntervalMs: number;
  /** Concurrent tool calls per key on this instance. */
  maxParallelPerKey: number;
  /** Sessions with no request for this long are closed. */
  sessionIdleMs: number;
  /**
   * Offer the optional standalone event stream (GET /mcp). Off: GET answers 405, which the spec allows and every client
   * accepts. Behind an HTTP/2 front end (Azure) Node's fetch leaves a POST stuck while that long-lived GET is open, so tool
   * calls hung. Everything the server sends (progress, confirmations, tools changed) rides on the request that caused it.
   */
  standaloneStream: boolean;
  /** How long /api/mcp/session answers are cached per key. */
  sessionCacheMs: number;
  /** Confirmation tokens are valid this long. */
  confirmTtlMs: number;
  version: string;
  /** OAuth browser sign-in (design 4.6). Null: keys only. */
  oauth: OAuthSettings | null;
}

const here = path.dirname(fileURLToPath(import.meta.url));

function bool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value.trim() === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(value.trim().toLowerCase());
}

function int(value: string | undefined, fallback: number): number {
  const n = Number.parseInt(value ?? '', 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const serverSecret = env['Mcp__ServerSecret'] ?? env['MCP_SERVER_SECRET'] ?? '';
  if (serverSecret.length < 32) {
    throw new Error('Mcp__ServerSecret must be set (at least 32 characters).');
  }
  return {
    port: int(env['PORT'], 8100),
    apiBase: (env['EZOFIS_API_INTERNAL'] ?? 'http://127.0.0.1:5000').replace(/\/+$/, ''),
    publicBase: (env['EZOFIS_PUBLIC_BASE'] ?? '').replace(/\/+$/, ''),
    serverSecret,
    enabled: bool(env['Mcp__Enabled'], true),
    allowedOrigins: (env['Mcp__AllowedOrigins'] ?? '')
      .split(',')
      .map((o) => o.trim())
      .filter(Boolean),
    toolsPath: env['MCP_TOOLS_PATH'] ?? path.resolve(here, '..', 'generated', 'tools.json'),
    apiTimeoutMs: int(env['MCP_API_TIMEOUT_MS'], 90_000),
    pollIntervalMs: int(env['MCP_POLL_INTERVAL_MS'], 5_000),
    maxParallelPerKey: int(env['MCP_MAX_PARALLEL_PER_KEY'], 8),
    sessionIdleMs: int(env['MCP_SESSION_IDLE_MS'], 30 * 60_000),
    standaloneStream: bool(env['MCP_STANDALONE_STREAM'], false),
    sessionCacheMs: int(env['MCP_SESSION_CACHE_MS'], 30_000),
    confirmTtlMs: int(env['MCP_CONFIRM_TTL_MS'], 10 * 60_000),
    version: env['MCP_VERSION'] ?? '0.1.0',
    oauth: oauthSettings(env),
  };
}
