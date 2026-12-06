import { randomUUID } from 'node:crypto';
import { isAccessToken } from './auth/oauth.js';
import { attestationHeader } from './crypto.js';

/** Who is calling: the person's key and the MCP client, for the headers of design section 3.1. */
export interface Caller {
  key: string;
  clientName: string;
  correlationId?: string;
}

export interface ApiRequest {
  method: string;
  /** Path with path parameters already filled in, starting with `/api/`. */
  path: string;
  query?: Record<string, unknown>;
  body?: unknown;
  tool: string;
  headers?: Record<string, string>;
  /** Read calls are retried once on 502/503/504 (design section 10.3). Writes never are. */
  retryRead?: boolean;
  signal?: AbortSignal;
}

export interface ApiResponse {
  status: number;
  ok: boolean;
  body: unknown;
  headers: Headers;
  /** Set when the API was not reached or did not answer in time. */
  network?: 'unreachable' | 'timeout';
}

export type FetchLike = typeof fetch;

function appendQuery(url: URL, query: Record<string, unknown>): void {
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined || v === null) continue;
    if (Array.isArray(v)) for (const item of v) url.searchParams.append(k, String(item));
    else if (typeof v === 'object') url.searchParams.set(k, JSON.stringify(v));
    else url.searchParams.set(k, String(v));
  }
}

/**
 * The only way the MCP server talks to EZOFIS: the person's key in `X-API-Key`, the attestation, the tool name
 * and a correlation id. It holds no credentials of its own (design section 11.2).
 */
export class ApiClient {
  constructor(
    private readonly opts: { base: string; secret: string; timeoutMs: number; fetch?: FetchLike },
  ) {}

  async call(caller: Caller, req: ApiRequest): Promise<ApiResponse> {
    const first = await this.once(caller, req);
    if (req.retryRead && (first.network === 'unreachable' || [502, 503, 504].includes(first.status))) {
      return this.once(caller, req);
    }
    return first;
  }

  private async once(caller: Caller, req: ApiRequest): Promise<ApiResponse> {
    const url = new URL(this.opts.base + req.path);
    if (req.query) appendQuery(url, req.query);
    const method = req.method.toUpperCase();
    const headers: Record<string, string> = {
      accept: 'application/json',
      // A connected app's access token has its own header; it is never sent on as Authorization.
      [isAccessToken(caller.key) ? 'x-mcp-access-token' : 'x-api-key']: caller.key,
      'x-ezofis-mcp': attestationHeader({
        secret: this.opts.secret,
        key: caller.key,
        client: caller.clientName,
        method,
        path: url.pathname,
      }),
      'x-ezofis-tool': req.tool,
      'x-correlation-id': caller.correlationId ?? randomUUID(),
      ...req.headers,
    };
    let body: string | undefined;
    if (req.body !== undefined && method !== 'GET' && method !== 'HEAD') {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(req.body);
    }

    const timeout = AbortSignal.timeout(this.opts.timeoutMs);
    const signal = req.signal ? AbortSignal.any([req.signal, timeout]) : timeout;
    let res: Response;
    try {
      res = await (this.opts.fetch ?? fetch)(url, { method, headers, body, signal, redirect: 'manual' });
    } catch (err) {
      const timedOut = timeout.aborted || (err instanceof Error && err.name === 'TimeoutError');
      return { status: timedOut ? 504 : 503, ok: false, body: undefined, headers: new Headers(), network: timedOut ? 'timeout' : 'unreachable' };
    }

    const text = await res.text();
    let parsed: unknown = text;
    if (text && (res.headers.get('content-type') ?? '').includes('json')) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = text;
      }
    } else if (!text) {
      parsed = undefined;
    }
    return { status: res.status, ok: res.ok, body: parsed, headers: res.headers };
  }
}
