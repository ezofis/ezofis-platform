import type { Catalog, CatalogTool } from './catalog.js';
import type { ApiClient, ApiResponse } from './api.js';
import { canonicalJson, checkConfirmToken, idempotencyKey, makeConfirmToken, sha256Hex } from './crypto.js';
import { errorResult, mapApiError, toolError, type ToolError } from './errors.js';
import { buildRequest, successResult, type CallContext, type ExecResult } from './executor.js';
import { whyNotCallable } from './session.js';

/**
 * `ezofis_batch` (docs/architecture/mcp-batch-approval.md): several changes to one form, approved once.
 * Only tools whose definition says `batch` may be in a list; each call still goes to its own route with the same checks.
 */

export const BATCH_TOOL = 'ezofis_batch';
export const MAX_BATCH_CALLS = 25;
/** No new call starts after this: no tool call runs longer than 120 s (design 3.2). */
const START_LIMIT_MS = 100_000;

export interface BatchDeps {
  api: ApiClient;
  catalog: Catalog;
  secret: string;
  confirmTtlMs: number;
  now?: () => number;
}

interface Item {
  tool: CatalogTool;
  /** The call's own inputs: no `form_id`, `etag` or `confirm`. */
  args: Record<string, unknown>;
}

interface Design {
  name?: string;
  etag?: string;
  live?: boolean;
  published_workflows?: string;
  panels?: { panel_id?: string; title?: string; fields?: { field_id?: string; label?: string }[] }[];
}

/** Which answer field a later call may take from an earlier one: `{from_call: 1, field: "field_id"}`. */
const CREATES: Record<string, { field: string; answer: string }> = {
  form_panel_add: { field: 'panel_id', answer: 'panel' },
  form_field_add: { field: 'field_id', answer: 'field' },
};

interface Ref {
  from_call: number;
  field: string;
}

const isRef = (v: unknown): v is Ref => !!v && typeof v === 'object' && !Array.isArray(v) && 'from_call' in v;

function fail(e: ToolError): ExecResult {
  return { result: errorResult(e), outcome: `error:${e.error}`, httpStatus: e.status };
}

const invalid = (message: string) => toolError(422, 'invalid', message);

function apiError(res: ApiResponse): ToolError {
  if (res.network === 'timeout') return toolError(504, 'timeout', 'EZOFIS did not answer in time. The change may still have happened: read before trying again.');
  if (res.network === 'unreachable') return toolError(503, 'unavailable');
  return mapApiError(res.status, res.body, res.headers.get('retry-after'));
}

/** Everything wrong with the list that can be told without calling the API. */
function parse(deps: BatchDeps, ctx: CallContext, input: Record<string, unknown>): { formId: string; etag: string; items: Item[] } | { error: ToolError } {
  const calls = input['calls'];
  if (!Array.isArray(calls) || !calls.length) return { error: invalid('calls must list at least one change.') };
  if (calls.length > MAX_BATCH_CALLS) return { error: toolError(422, 'batch_too_large', `At most ${MAX_BATCH_CALLS} changes in one batch. Send them as smaller batches.`) };

  let formId = '';
  let etag = '';
  const items: Item[] = [];
  for (const [i, call] of calls.entries()) {
    const at = `Change ${i + 1}`;
    const { name, arguments: raw } = (call ?? {}) as { name?: unknown; arguments?: unknown };
    const tool = deps.catalog.byName.get(String(name ?? ''));
    if (!tool || !deps.catalog.meta(tool).batch) {
      return { error: toolError(422, 'not_batchable', `${at}: "${String(name ?? '')}" cannot be part of a batch. Call it on its own.`) };
    }
    const blocked = whyNotCallable(deps.catalog, ctx.session, tool);
    if (blocked) return { error: toolError(403, blocked.error, blocked.message) };
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: invalid(`${at}: arguments are missing.`) };
    const { form_id: form, etag: own, confirm: _confirm, ...args } = raw as Record<string, unknown>;

    if (typeof form !== 'string' || !form) return { error: invalid(`${at}: form_id is required.`) };
    if (formId && form !== formId) return { error: invalid(`${at}: one batch changes one form.`) };
    formId = form;
    if (i === 0) {
      if (typeof own !== 'string' || !own) return { error: invalid('Change 1: etag is required (from form_design_get).') };
      etag = own;
    }

    const schema = tool.inputSchema as { properties?: Record<string, unknown>; required?: string[] };
    const unknown = Object.keys(args).filter((k) => !schema.properties?.[k]);
    if (unknown.length) return { error: invalid(`${at}: unknown input ${unknown.join(', ')}.`) };
    const missing = (schema.required ?? []).filter((k) => k !== 'form_id' && k !== 'etag' && (args[k] === undefined || args[k] === null || args[k] === ''));
    if (missing.length) return { error: invalid(`${at}: missing ${missing.join(', ')}.`) };

    for (const value of Object.values(args)) {
      if (!isRef(value)) continue;
      const source = items[value.from_call - 1];
      if (!source || CREATES[source.tool.name]?.field !== value.field) {
        return { error: invalid(`${at}: from_call must name an earlier change that creates a ${String(value.field)}.`) };
      }
    }
    items.push({ tool, args });
  }
  return { formId, etag, items };
}

/** Text written by people or the assistant, kept on one line and short, so it cannot pass for another line of the list. */
function plain(v: unknown, max = 80): string {
  const text = (typeof v === 'string' ? v : JSON.stringify(v)).replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').trim();
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/** One numbered line per change, with the form's own names in place of ids. */
export function describeChanges(design: Design, items: { tool: { name: string }; args: Record<string, unknown> }[]): string[] {
  const panels = design.panels ?? [];
  const fields = new Map(panels.flatMap((p) => p.fields ?? []).map((f) => [f.field_id, f.label]));
  const panelNames = new Map(panels.map((p) => [p.panel_id, p.title]));

  const named = (value: unknown, known: Map<string | undefined, string | undefined>, kind: 'field' | 'panel'): string => {
    if (isRef(value)) {
      const source = items[value.from_call - 1]?.args ?? {};
      return `"${plain(source['label'] ?? source['title'])}" (new in change ${value.from_call})`;
    }
    const name = known.get(String(value));
    return name !== undefined ? `"${plain(name)}"` : `the ${kind} with id ${plain(value)} (not on the form now)`;
  };
  const settings = (v: unknown): string =>
    v && typeof v === 'object'
      ? Object.entries(v)
          .map(([k, x]) => `${k}: ${plain(x, 200)}`)
          .join(', ')
      : '';

  return items.map(({ tool, args }, i) => {
    const field = () => named(args['field_id'], fields, 'field');
    const parts: string[] = [];
    if (tool.name === 'form_panel_add') {
      parts.push(`Add the panel "${plain(args['title'])}"`);
      if (args['after_panel_id']) parts.push(`after ${named(args['after_panel_id'], panelNames, 'panel')}`);
    } else if (tool.name === 'form_field_add') {
      parts.push(`Add the ${plain(args['type'])} field "${plain(args['label'])}"`);
      if (args['panel_id']) parts.push(`to ${named(args['panel_id'], panelNames, 'panel')}`);
      if (args['after_field_id']) parts.push(`after ${named(args['after_field_id'], fields, 'field')}`);
      if (args['required']) parts.push('(required)');
      if (args['settings']) parts.push(`[${settings(args['settings'])}]`);
    } else if (tool.name === 'form_field_update') {
      const what: string[] = [];
      if (args['label'] !== undefined) what.push(`new label: "${plain(args['label'])}"`);
      if (args['required'] !== undefined) what.push(args['required'] ? 'required' : 'not required');
      if (args['settings']) what.push(settings(args['settings']));
      if (args['force_rename']) what.push('rename even though other things use the old name');
      parts.push(`Change ${field()}: ${what.join(', ') || 'nothing'}`);
    } else if (tool.name === 'form_field_move') {
      parts.push(`Move ${field()}`);
      if (args['panel_id']) parts.push(`into ${named(args['panel_id'], panelNames, 'panel')}`);
      parts.push(args['after_field_id'] ? `after ${named(args['after_field_id'], fields, 'field')}` : 'to the top of the panel');
    } else if (tool.name === 'form_rules_set') {
      const rules = Array.isArray(args['rules']) ? args['rules'] : [];
      parts.push(rules.length ? `Replace all show, hide and require rules with ${rules.length}: ${plain(rules, 400)}` : 'Remove every show, hide and require rule');
    } else {
      parts.push(`${tool.name}: ${plain(args, 200)}`);
    }
    return `${i + 1}. ${parts.join(' ')}`;
  });
}

export async function runBatch(deps: BatchDeps, input: Record<string, unknown>, ctx: CallContext): Promise<ExecResult> {
  const now = deps.now ?? Date.now;
  const parsed = parse(deps, ctx, input);
  if ('error' in parsed) return fail(parsed.error);
  const { formId, items } = parsed;
  const base = `/api/forms/${encodeURIComponent(formId)}/design`;

  const readDesign = () => deps.api.call(ctx.caller, { method: 'GET', path: base, tool: 'form_design_get', retryRead: true, signal: ctx.signal });
  const read = await readDesign();
  if (!read.ok) return fail(apiError(read));
  const design = (read.body ?? {}) as Design;
  if (design.etag && design.etag !== parsed.etag) {
    return fail(toolError(409, 'stale_etag', 'The form changed since you read it. Read it again and rebuild the batch. Nothing was changed.'));
  }

  // Try the changes in memory, up to the first one that needs an id which does not exist yet.
  const dry: Record<string, unknown>[] = [];
  for (const { tool, args } of items) {
    if (Object.values(args).some(isRef)) break;
    dry.push({ op: tool.name.replace(/^form_/, ''), ...args });
  }
  if (dry.length) {
    const checked = await deps.api.call(ctx.caller, { method: 'POST', path: `${base}/validate`, body: { changes: dry }, tool: 'form_validate', signal: ctx.signal });
    if (!checked.ok) return fail(apiError(checked));
    const issues = (checked.body as { issues?: { text?: string; severity?: string }[] } | undefined)?.issues ?? [];
    // Only what these changes break: older problems of the form do not block the batch.
    const broken = issues.find((x) => x.severity !== 'warning' && /^Change \d+ /.test(x.text ?? ''));
    if (broken) return fail(invalid(`${broken.text} Nothing was changed.`));
  }

  const signed = input['calls'];
  let approval: string | undefined;
  if (design.live) {
    const facts = { form: design.name ?? formId, published_workflows: design.published_workflows ?? '' };
    const factsHash = sha256Hex(canonicalJson(facts));
    const token = { secret: deps.secret, key: ctx.caller.key, tool: BATCH_TOOL, args: signed, factsHash };
    const title = typeof input['title'] === 'string' && input['title'] ? `The assistant calls this "${plain(input['title'])}". ` : '';
    const summary = [
      `${title}${items.length} change(s) to the form "${plain(facts.form)}", used by published workflows (${plain(facts.published_workflows, 200)}), so people see each change at once.`,
      ...describeChanges(design, items),
      'If a change fails, the ones before it stay.',
    ].join('\n');

    const ask = (extra: Record<string, unknown> = {}): ExecResult => {
      const made = makeConfirmToken(token, deps.confirmTtlMs);
      const body = {
        needs_confirmation: true,
        action: BATCH_TOOL,
        summary,
        facts,
        confirm_token: made.token,
        expires_at: new Date(made.expiresAt).toISOString(),
        how_to_confirm: `Show the whole summary to the person. Only if they agree, call ${BATCH_TOOL} again with the same calls and confirm: "<confirm_token>". Any change to the list needs a new summary.`,
        ...extra,
      };
      return {
        result: { structuredContent: body, content: [{ type: 'text', text: `Needs the person's confirmation: ${summary}\n${JSON.stringify(body)}` }] },
        outcome: 'needs_confirmation',
      };
    };

    const confirm = input['confirm'];
    if (typeof confirm === 'string' && confirm) {
      const check = checkConfirmToken(confirm, token);
      if (check === 'expired') return fail(toolError(409, 'confirmation_expired'));
      if (check === 'mismatch') return fail(toolError(409, 'confirmation_mismatch'));
      if (check === 'facts_changed') return ask({ facts_changed: true });
      approval = confirm;
    } else {
      const answer = ctx.elicit ? await ctx.elicit(summary) : 'unsupported';
      if (answer === 'decline') {
        return { result: successResult({ cancelled: true, action: BATCH_TOOL, message: 'The person did not confirm. Nothing was changed.' }), outcome: 'cancelled' };
      }
      if (answer === 'cancel') return ask({ prompt_dismissed: true });
      if (answer === 'unsupported') return ask();
      approval = 'asked';
    }
  }

  const started = now();
  const applied: { change: number; tool: string; headline?: string; id?: string }[] = [];
  const created: (string | undefined)[] = [];
  let etag = parsed.etag;
  let failed: { change: number; tool: string; error: string; message: string; status: number } | undefined;
  let stopped: string | undefined;

  for (const [i, { tool, args }] of items.entries()) {
    if (now() - started > START_LIMIT_MS) {
      stopped = 'time_limit';
      break;
    }
    // Nobody approved a live change: look again before each later write, so a form published meanwhile is not changed silently.
    if (!approval && i > 0) {
      const again = await readDesign();
      if (!again.ok || (again.body as Design | undefined)?.live) {
        stopped = again.ok ? 'form_became_live' : 'could_not_check_form';
        break;
      }
    }
    const failure = (e: ToolError) => ({ change: i + 1, tool: tool.name, error: e.error, message: e.message, status: e.status });
    const resolved = Object.fromEntries(Object.entries(args).map(([k, v]) => [k, isRef(v) ? created[v.from_call - 1] : v]));
    if (Object.values(resolved).some((v) => v === undefined)) {
      failed = failure(toolError(409, 'missing_new_id', 'An earlier change did not answer with the new id. Read the form again.'));
      break;
    }
    const built = buildRequest(deps.catalog.meta(tool), { form_id: formId, ...resolved });
    if ('error' in built) {
      failed = failure(built.error);
      break;
    }
    const res = await deps.api.call(ctx.caller, {
      method: deps.catalog.meta(tool).method.toUpperCase(),
      path: built.request.path,
      query: built.request.query,
      body: built.request.body,
      tool: tool.name,
      headers: { 'if-match': etag, 'idempotency-key': idempotencyKey(ctx.caller.key, tool.name, { form_id: formId, etag, ...resolved }, approval) },
      signal: ctx.signal,
    });
    if (!res.ok) {
      failed = failure(apiError(res));
      break;
    }
    const answer = (res.body ?? {}) as Record<string, unknown>;
    const creates = CREATES[tool.name];
    const id = creates ? (answer[creates.answer] as Record<string, unknown> | undefined)?.[creates.field] : undefined;
    created[i] = typeof id === 'string' ? id : undefined;
    applied.push({ change: i + 1, tool: tool.name, headline: typeof answer['headline'] === 'string' ? answer['headline'] : undefined, id: created[i] });
    await ctx.progress?.(i + 1, items.length);

    // Only the ETag of our own write: a fresh one is never fetched to push a change through (design 10.4).
    if (typeof answer['etag'] === 'string') etag = answer['etag'];
    else if (i + 1 < items.length) {
      stopped = 'no_new_etag';
      break;
    }
  }

  const done = applied.length + (failed ? 1 : 0);
  const notRun = items.slice(done).map((item, i) => ({ change: done + i + 1, tool: item.tool.name }));
  const headline = failed
    ? `${applied.length} of ${items.length} changes applied. Change ${failed.change} failed: ${failed.message}`
    : stopped
      ? `${applied.length} of ${items.length} changes applied, then stopped (${stopped}).`
      : `All ${items.length} changes applied.`;
  const result = successResult({ headline, applied, failed: failed ?? null, not_run: notRun, stopped: stopped ?? null, etag });
  if (!failed) return { result, outcome: 'ok' };
  return { result: { ...result, isError: true }, outcome: `error:${failed.error}`, httpStatus: failed.status };
}
