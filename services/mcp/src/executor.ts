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
  /** Tells the client its tool list changed, on the response of this call (there is no standalone stream to send it on). */
  listChanged?: () => Promise<void>;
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

/** Used in summaries when the manifest has no `confirm_summary`. */
const SAFETY_WORDS: Record<string, string> = {
  draft_or_live: 'This saves straight to live: the evaluation gate is off for this agent.',
  live_if: 'The target is live: others see the change at once.',
  live: 'Others see this or act on it at once.',
  destructive: '',
};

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
  return template.replace(/\{([A-Za-z0-9_.]+)(?:\|([^{}]*))?\}/g, (_, path: string, missing?: string) => {
    const v = getPath(scope, path);
    if (v === undefined || v === null) return missing ?? '(unknown)';
    if (Array.isArray(v)) return v.map((x) => (typeof x === 'object' ? JSON.stringify(x) : String(x))).join(', ');
    return typeof v === 'object' ? JSON.stringify(v) : String(v);
  });
}

/** Fills `{name}` in a route from `params`. Returns null when a value is missing. */
export function fillRoute(route: string, params: Record<string, unknown>): string | null {
  let missing = false;
  const filled = route.replace(/\{([^}]+)\}/g, (_, name: string) => {
    const v = params[name] ?? getPath(params, name); // `{body.review}`: a nested input
    if (v === undefined || v === null || v === '') {
      missing = true;
      return '';
    }
    return encodeURIComponent(String(v));
  });
  return missing ? null : filled;
}

/** Only the listed dotted paths of `body`, in the same nesting (`used_by.count` → `{used_by: {count}}`); missing ones are left out. */
export function pickFields(body: unknown, fields: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of fields) {
    const v = getPath(body, f);
    if (v === undefined) continue;
    const parts = f.split('.');
    let cur = out;
    for (const p of parts.slice(0, -1)) {
      if (cur[p] === null || typeof cur[p] !== 'object') cur[p] = {};
      cur = cur[p] as Record<string, unknown>;
    }
    cur[parts[parts.length - 1]!] = v;
  }
  return out;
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
const PARAM = /\{([^}]+)\}/g;

/** `{tables|rules}` (#616): the input whose value is one of the choices, singular or plural (`kind: table` → `tables`). */
function pickChoice(choices: string[], input: Record<string, unknown>): { value: string; inputName: string } | null {
  for (const [k, v] of Object.entries(input)) {
    if (typeof v !== 'string') continue;
    if (choices.includes(v)) return { value: v, inputName: k };
    if (choices.includes(v + 's')) return { value: v + 's', inputName: k };
  }
  return null;
}

/** Maps tool inputs to the HTTP request (contract #616 section 2, design 5.1). */
export function buildRequest(meta: ToolMeta, input: Record<string, unknown>): { request: BuiltRequest } | { error: ToolError } {
  const rename = meta.rename_params ?? {};
  const inputNameOf = (routeName: string) => rename[routeName] ?? routeName;
  const routeNameOf = new Map(Object.entries(rename).map(([routeName, inputName]) => [inputName, routeName]));
  const hidden = new Set(meta.hidden_params ?? []);
  const pathParams = meta.path_params ?? [...meta.route.matchAll(PARAM)].map((m) => m[1]!);
  const queryParams = meta.query_params ?? [];

  const params: Record<string, unknown> = {};
  const used = new Set<string>();
  const missing: string[] = [];
  for (const p of pathParams) {
    if (p.includes('|')) {
      const choice = pickChoice(p.split('|'), input);
      if (choice) {
        params[p] = choice.value;
        used.add(choice.inputName);
      } else missing.push(p.split('|').join(' or '));
      continue;
    }
    const inputName = inputNameOf(p);
    params[p] = input[inputName];
    used.add(inputName);
    if (params[p] === undefined || params[p] === null || params[p] === '') missing.push(inputName);
  }
  const path = missing.length ? null : fillRoute(meta.route, params);
  if (path === null) {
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

  const method = meta.method.toUpperCase();
  let body: unknown;
  if (meta.body_param) {
    body = input[meta.body_param];
  } else if (meta.no_body) {
    body = undefined;
  } else {
    // body_fields: only those inputs; otherwise every input that is not a path, query, hidden or control input.
    const allowed = meta.body_fields ? new Set(meta.body_fields) : null;
    const rest: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(input)) {
      if (used.has(k) || hidden.has(k) || CONTROL_INPUTS.has(k)) continue;
      if (allowed && !allowed.has(k)) continue;
      rest[routeNameOf.get(k) ?? k] = v;
    }
    // #616: an Agent Builder input named `body` holds the route body's own fields, so they are not nested; `note` beside it joins them.
    const inner = rest['body'];
    if (meta.agent_builder_rules && inner !== null && typeof inner === 'object' && !Array.isArray(inner)) {
      delete rest['body'];
      for (const [k, v] of Object.entries(inner)) if (!(k in rest)) rest[k] = v;
    }
    body = Object.keys(rest).length || (method !== 'GET' && method !== 'DELETE') ? rest : undefined;
  }
  if (method === 'GET' || (method === 'DELETE' && !meta.body_param)) {
    // GET and DELETE carry no body: anything left goes to the query string.
    if (body && typeof body === 'object' && !meta.body_param && !meta.body_fields) Object.assign(query, body);
    body = undefined;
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

/** A read behind the confirmation may say the action would be refused: then the person is not asked. */
export function refusalIn(facts: Record<string, unknown>): ToolError | null {
  for (const fact of Object.values(facts)) {
    const r = getPath(fact, 'refusal') as { status?: unknown; error?: unknown; message?: unknown } | undefined;
    if (r && typeof r.error === 'string') return toolError(typeof r.status === 'number' ? r.status : 409, r.error, typeof r.message === 'string' ? r.message : undefined);
  }
  return null;
}

/** A tool may say, in its definition, when a fact makes the action pointless: then the person is not asked. */
export function refuseWhen(meta: { refuse_when?: { fact: string; field: string; values: unknown[]; message: string } }, facts: Record<string, unknown>): ToolError | null {
  const rule = meta.refuse_when;
  if (!rule) return null;
  const value = getPath(facts[rule.fact], rule.field);
  return rule.values.some((v) => canonicalJson(v) === canonicalJson(value)) ? toolError(400, 'invalid', rule.message) : null;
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
      facts[spec.as] = spec.fields ? pickFields(res.body, spec.fields) : res.body;
    }
    return { facts };
  }

  private summary(tool: CatalogTool, args: Record<string, unknown>, facts: Record<string, unknown>): string {
    const m = this.opts.catalog.meta(tool);
    const fallback = `${tool.title ?? tool.name} with ${canonicalJson(args)}. ${SAFETY_WORDS[m.safety] ?? ''}`.trim();
    const text = m.confirm_summary ? renderTemplate(m.confirm_summary, { ...args, args, facts, ...facts }) : fallback;
    return m.safety === 'destructive' && !m.recoverable && !text.startsWith('This cannot be undone.') ? `This cannot be undone. ${text}` : text;
  }

  private needsConfirmation(
    ctx: CallContext,
    tool: CatalogTool,
    args: Record<string, unknown>,
    facts: Record<string, unknown>,
    factsHash: string,
    factsChanged = false,
    summaryOverride?: string,
    dismissed = false,
  ): ExecResult {
    const m = this.opts.catalog.meta(tool);
    const { token, expiresAt } = makeConfirmToken(
      { secret: this.opts.secret, key: ctx.caller.key, tool: tool.name, args, factsHash },
      this.opts.confirmTtlMs,
    );
    const summary = summaryOverride ?? this.summary(tool, args, facts);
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
    if (dismissed) {
      // The client closed the prompt without an answer (a headless client does this every time). That is no refusal: ask in chat instead.
      body['prompt_dismissed'] = true;
      body['how_to_confirm'] = `The client closed the confirmation prompt without an answer. Show the summary to the person in the conversation and ask. Only if they say yes, call ${tool.name} again with the same input and confirm: "<confirm_token>". If they say no, do nothing.`;
    }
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
    // Only a confirmation sets the confirm flag (#616: the coding agent never sends confirmLive).
    if (m.confirm_body_flag) delete allArgs[m.confirm_body_flag];
    const { confirm, etag, ...args } = allArgs;
    const builtOrError = buildRequest(m, args);
    if ('error' in builtOrError) return err(builtOrError.error);
    const built = builtOrError.request;

    let confirmToken: string | undefined;
    // #616 agent_use_attach: the API itself refuses a live target (409 `…_is_live`) unless the confirm flag is set,
    // so the server tries without it and asks the person only when the API says the target is live.
    const apiDecides = m.confirm === 'if_live' && !!m.confirm_body_flag && !m.live_check;
    let setFlag = false;
    const cancelled = (): ExecResult => ({
      result: successResult({ cancelled: true, action: tool.name, message: 'The person did not confirm. Nothing was changed.' }),
      outcome: 'cancelled',
    });
    const noFacts = sha256Hex(canonicalJson({}));
    let expectDraft = false;
    let shownFacts: Record<string, unknown> | undefined;

    if (apiDecides) {
      if (typeof confirm === 'string' && confirm) {
        const check = checkConfirmToken(confirm, { secret: this.opts.secret, key: ctx.caller.key, tool: tool.name, args, factsHash: noFacts });
        if (check === 'expired') return err(toolError(409, 'confirmation_expired'));
        if (check !== 'ok') return err(toolError(409, 'confirmation_mismatch'));
        confirmToken = confirm;
        setFlag = true;
      }
    } else if (m.confirm !== 'never') {
      const live = m.confirm === 'always' ? true : await this.isLive(ctx, tool, built.params);
      if (typeof live === 'object') return err(live.error);
      // #616 G-14: a save the server did not ask about must stay a draft; the API refuses it (409 save_would_be_live) if the gate went off meanwhile.
      if (!live && m.live_check && m.safety === 'draft_or_live') expectDraft = true;
      if (live) {
        // Facts may use any input (bulk tools list their requests in the body), path parameters win.
        const read = await this.readFacts(ctx, tool, { ...args, ...built.params });
        if ('error' in read) return err(read.error);
        const facts = read.facts;
        const refused = refusalIn(facts) ?? refuseWhen(this.opts.catalog.meta(tool), facts);
        if (refused) return err(refused);
        shownFacts = facts;
        const factsHash = sha256Hex(canonicalJson(facts));
        if (typeof confirm === 'string' && confirm) {
          const check = checkConfirmToken(confirm, { secret: this.opts.secret, key: ctx.caller.key, tool: tool.name, args, factsHash });
          if (check === 'expired') return err(toolError(409, 'confirmation_expired'));
          if (check === 'mismatch') return err(toolError(409, 'confirmation_mismatch'));
          if (check === 'facts_changed') return this.needsConfirmation(ctx, tool, args, facts, factsHash, true);
          confirmToken = confirm;
        } else if (ctx.elicit) {
          const answer = await ctx.elicit(this.summary(tool, args, facts));
          if (answer === 'decline') return cancelled();
          if (answer === 'cancel') return this.needsConfirmation(ctx, tool, args, facts, factsHash, false, undefined, true);
          if (answer === 'unsupported') return this.needsConfirmation(ctx, tool, args, facts, factsHash);
        } else {
          return this.needsConfirmation(ctx, tool, args, facts, factsHash);
        }
      }
    }

    const method = m.method.toUpperCase();
    const send = (flag: boolean) => {
      const headers: Record<string, string> = {};
      if (typeof etag === 'string' && etag) headers['if-match'] = etag;
      else if (m.if_match_fact && shownFacts) {
        // #616 G-13: the head the person was shown (facts were re-read and hashed for this token), so a change after that is refused.
        const shown = getPath(shownFacts, m.if_match_fact);
        if (typeof shown === 'string' && shown) headers['if-match'] = shown;
      }
      if (expectDraft) headers['x-expect-save-mode'] = 'draft';
      if (method !== 'GET') headers['idempotency-key'] = idempotencyKey(ctx.caller.key, tool.name, args, flag ? (confirmToken ?? 'confirmed') : confirmToken);
      const body = flag && m.confirm_body_flag ? { ...((built.body as Record<string, unknown> | undefined) ?? {}), [m.confirm_body_flag]: true } : built.body;
      return this.opts.api.call(ctx.caller, {
        method,
        path: built.path,
        query: built.query,
        body,
        tool: tool.name,
        headers,
        retryRead: m.safety === 'read',
        signal: ctx.signal,
      });
    };
    let res = await send(setFlag);
    if (!res.ok && apiDecides && !setFlag && res.status === 409) {
      const refusal = this.apiError(res);
      if (/_is_live$/.test(refusal.error)) {
        const summary = `${this.summary(tool, args, {})} ${refusal.message}`.trim();
        const answer = ctx.elicit ? await ctx.elicit(summary) : 'unsupported';
        if (answer === 'decline') return cancelled();
        if (answer === 'cancel') return this.needsConfirmation(ctx, tool, args, {}, noFacts, false, summary, true);
        if (answer === 'unsupported') return this.needsConfirmation(ctx, tool, args, {}, noFacts, false, summary);
        res = await send(true);
      }
    }
    if (!res.ok && expectDraft && res.status === 409) {
      const refusal = this.apiError(res);
      if (refusal.error === 'save_would_be_live') {
        // The gate went off between the check and the save: nothing was stored. Ask the person now.
        const read = await this.readFacts(ctx, tool, built.params);
        if ('error' in read) return err(read.error);
        return this.needsConfirmation(ctx, tool, args, read.facts, sha256Hex(canonicalJson(read.facts)), true);
      }
    }
    if (!res.ok) return err(this.apiError(res));

    const resEtag = res.headers.get('etag');
    let marked = markUntrusted(res.body, m.untrusted_paths ?? [], `${tool.name} answer`);
    // Clients show the model the answer, not `_meta`: put the ETag of a read where the update tool's `etag` input can use it (N-12).
    if (resEtag && method === 'GET' && marked && typeof marked === 'object' && !Array.isArray(marked) && !('etag' in marked)) {
      marked = { ...marked, etag: resEtag.replace(/^W\//, '').replace(/^"|"$/g, '') };
    }
    const extra: string[] = [];
    if (m.poll) extra.push(`This runs in the background: wait for it with job_wait {kind: "${m.poll}", id: <the id in this answer>}.`);
    if (m.uses_model_tokens) extra.push('This used AI credits of the organization.');
    const meta: Record<string, unknown> = {};
    if (m.untrusted_paths?.length) meta['ezofis/untrusted_paths'] = m.untrusted_paths;
    if (resEtag) meta['ezofis/etag'] = resEtag;
    return { result: successResult(marked, extra, Object.keys(meta).length ? meta : undefined), outcome: 'ok', httpStatus: res.status };
  }
}
