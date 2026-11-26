import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { ApiClient, ApiResponse, Caller } from './api.js';
import type { Catalog, CatalogTool, FactSpec, ToolMeta } from './catalog.js';
import { canonicalJson, checkConfirmToken, idempotencyKey, makeConfirmToken, sha256Hex } from './crypto.js';
import { errorResult, mapApiError, toolError, type ToolError } from './errors.js';
import { whyNotCallable, type EzofisSession } from './session.js';

/** Answer of the person to an elicitation. `unsupported`: the client could not ask, fall back to a token. */
export type ElicitAnswer = 'accept' | 'decline' | 'cancel' | 'unsupported';

export interface CallContext {
  caller: Caller;
  session: EzofisSession;
  /** Asks the person directly (design 5.4 point 3). Absent when the client did not declare elicitation. */
  elicit?: (message: string) => Promise<ElicitAnswer>;
  signal?: AbortSignal;
  progress?: (progress: number, total?: number, message?: string) => Promise<void>;
}

/** What happened, for the log line (design 3.6). */
export type Outcome = 'ok' | 'needs_confirmation' | 'cancelled' | `error:${string}`;

export interface ExecResult {
  result: CallToolResult;
  outcome: Outcome;
  httpStatus?: number;
}

export interface ExecutorOptions {
  api: ApiClient;
  catalog: Catalog;
  secret: string;
  confirmTtlMs: number;
}

interface BuiltRequest {
  path: string;
  query: Record<string, unknown>;
  body: unknown;
  /** Route parameter values by route name, also used to fill fact and live-check routes. */
  params: Record<string, unknown>;
}

const CONTROL_INPUTS = new Set(['confirm', 'etag']);

function err(e: ToolError): ExecResult {
  return { result: errorResult(e), outcome: `error:${e.error}`, httpStatus: e.status };
}

export function getPath(obj: unknown, dotted: string): unknown {
  let cur: unknown = obj;
  for (const part of dotted.split('.')) {
    if (cur === null || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

/** `{a.b}` placeholders from `scope`; unknown ones become "(unknown)". Values are never taken from model text alone for facts. */
export function renderTemplate(template: string, scope: Record<string, unknown>): string {
  return template.replace(/\{([A-Za-z0-9_.]+)\}/g, (_, path: string) => {
    const v = getPath(scope, path);
    if (v === undefined || v === null) return '(unknown)';
    if (Array.isArray(v)) return v.map((x) => (typeof x === 'object' ? JSON.stringify(x) : String(x))).join(', ');
    return typeof v === 'object' ? JSON.stringify(v) : String(v);
  });
}

/** Fills `{name}` in a route from `params`. Returns null when a value is missing. */
export function fillRoute(route: string, params: Record<string, unknown>): string | null {
  let missing = false;
  const filled = route.replace(/\{([A-Za-z0-9_]+)\}/g, (_, name: string) => {
    const v = params[name];
    if (v === undefined || v === null || v === '') {
      missing = true;
      return '';
    }
    return encodeURIComponent(String(v));
  });
  return missing ? null : filled;
}

/** A fact given as a plain route is named after its last fixed segment: `GET /api/workflows/{id}` → `workflow`. */
export function factSpec(entry: string | FactSpec): FactSpec {
  if (typeof entry !== 'string') return entry;
  const route = entry.trim();
  const segments = route.split(/\s+/).pop()!.split('/').filter((s) => s && !s.startsWith('{'));
  const last = segments[segments.length - 1] ?? 'fact';
  const as = last.length > 3 && last.endsWith('s') ? last.slice(0, -1) : last;
  return { as: as.replace(/[^A-Za-z0-9_]/g, '_'), route };
}

/** Maps tool inputs to the HTTP request (contract #616 section 2, design 5.1). */
export function buildRequest(meta: ToolMeta, input: Record<string, unknown>): { request: BuiltRequest } | { error: ToolError } {
  const rename = meta.rename_params ?? {};
  const inputNameOf = (routeName: string) => rename[routeName] ?? routeName;
  const routeNameOf = new Map(Object.entries(rename).map(([routeName, inputName]) => [inputName, routeName]));
  const hidden = new Set(meta.hidden_params ?? []);
  const pathParams = meta.path_params ?? [...meta.route.matchAll(/\{([A-Za-z0-9_]+)\}/g)].map((m) => m[1]!);
  const queryParams = meta.query_params ?? [];

  const params: Record<string, unknown> = {};
  const used = new Set<string>();
  for (const p of pathParams) {
    const inputName = inputNameOf(p);
    params[p] = input[inputName];
    used.add(inputName);
  }
  const path = fillRoute(meta.route, params);
  if (path === null) {
    const missing = pathParams.filter((p) => params[p] === undefined || params[p] === null || params[p] === '').map(inputNameOf);
    return {
      error: toolError(422, 'invalid', `Missing required input: ${missing.join(', ')}.`, {
        issues: missing.map((p) => ({ path: p, message: 'required' })),
      }),
    };
  }

  const query: Record<string, unknown> = {};
  for (const q of queryParams) {
    const inputName = inputNameOf(q);
    used.add(inputName);
    if (input[inputName] !== undefined) query[q] = input[inputName];
  }

  let body: unknown;
  if (meta.body_param) {
    body = input[meta.body_param];
  } else {
    const rest: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(input)) {
      if (used.has(k) || hidden.has(k) || CONTROL_INPUTS.has(k)) continue;
      rest[routeNameOf.get(k) ?? k] = v;
    }
    body = Object.keys(rest).length || meta.method.toUpperCase() !== 'GET' ? rest : undefined;
  }
  if (meta.method.toUpperCase() === 'GET' || meta.method.toUpperCase() === 'DELETE') {
    // GET and DELETE carry no body: anything left goes to the query string.
    if (body && typeof body === 'object' && !meta.body_param) Object.assign(query, body);
    body = meta.method.toUpperCase() === 'DELETE' && meta.body_param ? body : undefined;
  }
  return { request: { path, query, body, params: { ...input, ...params } } };
}

/**
 * Wraps text written by other people (design 11.1): `{untrusted: true, source, text}` at each listed path.
 * Paths are dotted, `[]` walks arrays: `items[].comment`.
 */
export function markUntrusted(body: unknown, paths: string[], source: string): unknown {
  if (!paths.length) return body;
  const copy = structuredClone(body);
  const walk = (node: unknown, parts: string[]): void => {
    if (node === null || typeof node !== 'object' || !parts.length) return;
    const [head, ...rest] = parts as [string, ...string[]];
    const isArray = head.endsWith('[]');
    const key = isArray ? head.slice(0, -2) : head;
    const obj = node as Record<string, unknown>;
    const target = key ? obj[key] : node;
    if (isArray) {
      if (Array.isArray(target)) {
        if (!rest.length) target.forEach((v, i) => (target[i] = wrap(v)));
        else target.forEach((item) => walk(item, rest));
      }
      return;
    }
    if (!rest.length) {
      if (key in obj) obj[key] = wrap(obj[key]);
      return;
    }
    walk(target, rest);
  };
  const wrap = (v: unknown) => (typeof v === 'string' ? { untrusted: true, source, text: v } : v);
  for (const p of paths) walk(copy, p.split('.'));
  return copy;
}

function headline(body: unknown): string {
  for (const k of ['headline', 'summary', 'message']) {
    const v = getPath(body, k);
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return 'Done.';
}

export function successResult(body: unknown, extraLines: string[] = [], meta?: Record<string, unknown>): CallToolResult {
  const structured: Record<string, unknown> =
    body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : Array.isArray(body) ? { items: body } : body === undefined ? {} : { result: body };
  const text = [headline(structured), ...extraLines, JSON.stringify(structured)].join('\n');
  return { structuredContent: structured, content: [{ type: 'text', text }], ...(meta ? { _meta: meta } : {}) };
}

export class Executor {
  constructor(private readonly opts: ExecutorOptions) {}

  private apiError(res: ApiResponse): ToolError {
    if (res.network === 'timeout') return toolError(504, 'timeout', 'EZOFIS did not answer in time. The change may still have happened: read before trying again.');
    if (res.network === 'unreachable') return toolError(503, 'unavailable');
    return mapApiError(res.status, res.body, res.headers.get('retry-after'));
  }

  /** Is an `if_live` call live? Reads `live_check` (e.g. the agent's gate mode, the workflow's state). */
  private async isLive(ctx: CallContext, tool: CatalogTool, params: Record<string, unknown>): Promise<boolean | { error: ToolError }> {
    const check = this.opts.catalog.meta(tool).live_check;
    if (!check) return true; // No way to tell: ask, the safe side.
    const [method, route] = check.route.trim().split(/\s+/).length === 2 ? (check.route.trim().split(/\s+/) as [string, string]) : ['GET', check.route.trim()];
    const path = fillRoute(route, params);
    if (path === null) return true;
    const res = await this.opts.api.call(ctx.caller, { method, path, tool: tool.name, retryRead: true, signal: ctx.signal });
    if (!res.ok) return { error: this.apiError(res) };
    return check.live_values.some((v) => canonicalJson(v) === canonicalJson(getPath(res.body, check.field)));
  }

  /** Read calls whose answers the summary is built from: facts come from the server, never from model text. */
  private async readFacts(
    ctx: CallContext,
    tool: CatalogTool,
    params: Record<string, unknown>,
  ): Promise<{ facts: Record<string, unknown> } | { error: ToolError }> {
    const facts: Record<string, unknown> = {};
    for (const entry of this.opts.catalog.meta(tool).confirm_facts ?? []) {
      const spec = factSpec(entry);
      const parts = spec.route.trim().split(/\s+/);
      const [method, route] = parts.length === 2 ? (parts as [string, string]) : ['GET', parts[0]!];
      const path = fillRoute(route, params);
      if (path === null) continue;
      const res = await this.opts.api.call(ctx.caller, { method, path, tool: tool.name, retryRead: true, signal: ctx.signal });
      if (!res.ok) return { error: this.apiError(res) };
      facts[spec.as] = res.body;
    }
    return { facts };
  }

  private summary(tool: CatalogTool, args: Record<string, unknown>, facts: Record<string, unknown>): string {
    const m = this.opts.catalog.meta(tool);
    const text = renderTemplate(m.confirm_summary ?? `Run ${tool.title ?? tool.name}.`, { ...args, args, facts, ...facts });
    return m.safety === 'destructive' && !text.startsWith('This cannot be undone.') ? `This cannot be undone. ${text}` : text;
  }

  private needsConfirmation(
    ctx: CallContext,
    tool: CatalogTool,
    args: Record<string, unknown>,
    facts: Record<string, unknown>,
    factsHash: string,
    factsChanged = false,
  ): ExecResult {
    const m = this.opts.catalog.meta(tool);
    const { token, expiresAt } = makeConfirmToken(
      { secret: this.opts.secret, key: ctx.caller.key, tool: tool.name, args, factsHash },
      this.opts.confirmTtlMs,
    );
    const summary = this.summary(tool, args, facts);
    const body: Record<string, unknown> = {
      needs_confirmation: true,
      action: tool.name,
      safety: m.safety,
      summary,
      facts,
      confirm_token: token,
      expires_at: new Date(expiresAt).toISOString(),
      how_to_confirm: `Show the summary to the person. Only if they agree, call ${tool.name} again with the same input and confirm: "<confirm_token>". Any change to the input needs a new summary.`,
    };
    if (factsChanged) body['facts_changed'] = true;
    return {
      result: {
        structuredContent: body,
        content: [{ type: 'text', text: `${factsChanged ? 'The situation changed. ' : ''}Needs the person's confirmation: ${summary}\n${JSON.stringify(body)}` }],
      },
      outcome: 'needs_confirmation',
    };
  }

  /** Runs a generated tool: checks, confirmation, the API call and the answer (design 5.4, 10.1, 10.3). */
  async execute(tool: CatalogTool, rawArgs: Record<string, unknown> | undefined, ctx: CallContext): Promise<ExecResult> {
    const m = this.opts.catalog.meta(tool);
    const blocked = whyNotCallable(this.opts.catalog, ctx.session, tool);
    if (blocked) return err(toolError(403, blocked.error, blocked.message));

    const allArgs = { ...(rawArgs ?? {}) };
    for (const h of m.hidden_params ?? []) delete allArgs[h];
    const { confirm, etag, ...args } = allArgs;
    const builtOrError = buildRequest(m, args);
    if ('error' in builtOrError) return err(builtOrError.error);
    const built = builtOrError.request;

    let confirmToken: string | undefined;
    if (m.confirm !== 'never') {
      const live = m.confirm === 'always' ? true : await this.isLive(ctx, tool, built.params);
      if (typeof live === 'object') return err(live.error);
      if (live) {
        const read = await this.readFacts(ctx, tool, built.params);
        if ('error' in read) return err(read.error);
        const facts = read.facts;
        const factsHash = sha256Hex(canonicalJson(facts));
        if (typeof confirm === 'string' && confirm) {
          const check = checkConfirmToken(confirm, { secret: this.opts.secret, key: ctx.caller.key, tool: tool.name, args, factsHash });
          if (check === 'expired') return err(toolError(409, 'confirmation_expired'));
          if (check === 'mismatch') return err(toolError(409, 'confirmation_mismatch'));
          if (check === 'facts_changed') return this.needsConfirmation(ctx, tool, args, facts, factsHash, true);
          confirmToken = confirm;
        } else if (ctx.elicit) {
          const answer = await ctx.elicit(this.summary(tool, args, facts));
          if (answer === 'decline' || answer === 'cancel') {
            return {
              result: successResult({ cancelled: true, action: tool.name, message: 'The person did not confirm. Nothing was changed.' }),
              outcome: 'cancelled',
            };
          }
          if (answer === 'unsupported') return this.needsConfirmation(ctx, tool, args, facts, factsHash);
        } else {
          return this.needsConfirmation(ctx, tool, args, facts, factsHash);
        }
      }
    }

    const method = m.method.toUpperCase();
    const headers: Record<string, string> = {};
    if (typeof etag === 'string' && etag) headers['if-match'] = etag;
    if (method !== 'GET') headers['idempotency-key'] = idempotencyKey(ctx.caller.key, tool.name, args, confirmToken);
    const res = await this.opts.api.call(ctx.caller, {
      method,
      path: built.path,
      query: built.query,
      body: built.body,
      tool: tool.name,
      headers,
      retryRead: m.safety === 'read',
      signal: ctx.signal,
    });
    if (!res.ok) return err(this.apiError(res));

    const marked = markUntrusted(res.body, m.untrusted_paths ?? [], `${tool.name} answer`);
    const extra: string[] = [];
    if (m.poll) extra.push(`This runs in the background: wait for it with job_wait {kind: "${m.poll}", id: <the id in this answer>}.`);
    if (m.uses_model_tokens) extra.push('This used AI credits of the organization.');
    const meta: Record<string, unknown> = {};
    if (m.untrusted_paths?.length) meta['ezofis/untrusted_paths'] = m.untrusted_paths;
    const resEtag = res.headers.get('etag');
    if (resEtag) meta['ezofis/etag'] = resEtag;
    return { result: successResult(marked, extra, Object.keys(meta).length ? meta : undefined), outcome: 'ok', httpStatus: res.status };
  }
}
