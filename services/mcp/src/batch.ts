import type { Catalog, CatalogTool } from './catalog.js';
import type { ApiClient, ApiResponse } from './api.js';
import { canonicalJson, checkConfirmToken, idempotencyKey, makeConfirmToken, sha256Hex } from './crypto.js';
import { errorResult, mapApiError, toolError, type ToolError } from './errors.js';
import { buildRequest, successResult, type CallContext, type ExecResult } from './executor.js';
import { whyNotCallable } from './session.js';

/**
 * `ezofis_batch` (docs/architecture/mcp-batch-approval.md): several changes to one form, workflow, portal or agent, approved once.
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
  open_requests?: number | null;
  panels?: { panel_id?: string; title?: string; fields?: { field_id?: string; label?: string }[] }[];
  steps?: Step[];
  url?: string;
  reach?: string;
  pages?: { page_id?: string; kind?: string; title?: string; settings?: { workflow_id?: string; markdown?: string; url?: string } }[];
  /** Names of the workflows the calls point to, read from the server for the summary. */
  workflow_names?: Map<string, string>;
  save?: { mode?: string };
  used_by?: { count?: number };
}

interface Step {
  step_id?: string;
  name?: string;
  assignees?: { name?: string | null; id?: string; field?: string }[];
  ways_out?: { way_out?: string; to_step_id?: string; connection_id?: string }[];
}

type Change = { tool: { name: string }; args: Record<string, unknown> };

/** What differs between the objects a batch can change. */
interface Subject {
  noun: 'form' | 'workflow' | 'portal' | 'agent';
  idInput: string;
  base: (id: string) => string;
  readTool: string;
  /** Whether a change is seen at once; by default the read's `live`. */
  isLive?: (design: Design) => boolean;
  /** Sent with every write nobody was asked about, so the API refuses it if it would go live. */
  unaskedHeaders?: Record<string, string>;
  /** The API route that tries changes in memory, where there is one. */
  dryRun?: { tool: string; op: (tool: string) => string };
  /** Why a call of a batchable tool must still be made on its own. */
  refuse?: (tool: string, args: Record<string, unknown>) => string | undefined;
  /** Checks against what was read, before anyone is asked. */
  check?: (deps: BatchDeps, ctx: CallContext, design: Design, items: Change[]) => Promise<ToolError | undefined>;
  /** What the person is told when the object is live; the facts a token is bound to. */
  facts: (design: Design, id: string) => Record<string, unknown>;
  liveSentence: (facts: Record<string, unknown>) => string;
  describe: (design: Design, items: Change[]) => string[];
}

/** Which answer field a later call may take from an earlier one: `{from_call: 1, field: "field_id"}`. */
const CREATES: Record<string, { field: string; answer: string }> = {
  form_panel_add: { field: 'panel_id', answer: 'panel' },
  form_field_add: { field: 'field_id', answer: 'field' },
  workflow_step_add: { field: 'step_id', answer: 'step' },
  portal_page_add: { field: 'page_id', answer: 'page' },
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
function parse(deps: BatchDeps, ctx: CallContext, input: Record<string, unknown>): { subject: Subject; id: string; etag: string; items: Item[] } | { error: ToolError } {
  const calls = input['calls'];
  if (!Array.isArray(calls) || !calls.length) return { error: invalid('calls must list at least one change.') };
  if (calls.length > MAX_BATCH_CALLS) return { error: toolError(422, 'batch_too_large', `At most ${MAX_BATCH_CALLS} changes in one batch. Send them as smaller batches.`) };

  let subject: Subject | undefined;
  let id = '';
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
    const mine = SUBJECTS[deps.catalog.meta(tool).toolset];
    if (!mine) return { error: toolError(422, 'not_batchable', `${at}: "${tool.name}" cannot be part of a batch. Call it on its own.`) };
    if (subject && mine !== subject) return { error: invalid(`${at}: one batch changes one kind of thing: a form, a workflow, a portal or an agent.`) };
    subject = mine;
    const { [mine.idInput]: target, etag: own, confirm: _confirm, ...args } = raw as Record<string, unknown>;

    if (typeof target !== 'string' || !target) return { error: invalid(`${at}: ${mine.idInput} is required.`) };
    if (id && target !== id) return { error: invalid(`${at}: one batch changes one ${mine.noun}.`) };
    id = target;
    const alone = mine.refuse?.(tool.name, args);
    if (alone) return { error: toolError(422, 'not_batchable', `${at}: ${alone}`) };
    if (i === 0) {
      if (typeof own !== 'string' || !own) return { error: invalid(`Change 1: etag is required (from ${mine.readTool}).`) };
      etag = own;
    }

    const schema = tool.inputSchema as { properties?: Record<string, unknown>; required?: string[] };
    const unknown = Object.keys(args).filter((k) => !schema.properties?.[k]);
    if (unknown.length) return { error: invalid(`${at}: unknown input ${unknown.join(', ')}.`) };
    const missing = (schema.required ?? []).filter((k) => k !== mine.idInput && k !== 'etag' && (args[k] === undefined || args[k] === null || args[k] === ''));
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
  // People are named in the prompt, so a new assignee must be something a person can read.
  for (const [i, item] of items.entries()) {
    const list = item.args['assignees'];
    if (Array.isArray(list) && list.some((a) => /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(String((a as { id?: unknown })?.id ?? '')))) {
      return { error: invalid(`Change ${i + 1}: in a batch give users by e-mail address and groups by name, not by id.`) };
    }
  }
  return { subject: subject!, id, etag, items };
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

/** One numbered line per workflow change, with step names in place of ids. */
export function describeWorkflowChanges(design: Design, items: Change[]): string[] {
  const steps = design.steps ?? [];
  const byId = new Map(steps.map((x) => [x.step_id, x]));

  const step = (value: unknown): string => {
    if (isRef(value)) return `"${plain(items[value.from_call - 1]?.args['name'])}" (new in change ${value.from_call})`;
    const name = byId.get(String(value))?.name;
    return name !== undefined ? `"${plain(name)}"` : `the step with id ${plain(value)} (not in the workflow now)`;
  };
  const people = (list: unknown): string =>
    Array.isArray(list) && list.length
      ? list
          .map((a: { kind?: string; id?: string; field?: string }) => (a.kind === 'form_field' ? `the person in field ${plain(a.field)}` : `${plain(a.kind)} ${plain(a.id)}`))
          .join(', ')
      : 'nobody';
  const now = (value: unknown): string =>
    (byId.get(String(value))?.assignees ?? []).map((a) => plain(a.name ?? a.field ?? a.id)).join(', ');
  const settings = (v: unknown): string =>
    v && typeof v === 'object'
      ? Object.entries(v)
          .map(([k, x]) => `${k}: ${plain(x, 300)}`)
          .join(', ')
      : '';
  const wayOut = (args: Record<string, unknown>): string => (args['way_out'] ? ` on "${plain(args['way_out'])}"` : '');

  return items.map(({ tool, args }, i) => {
    let line: string;
    if (tool.name === 'workflow_step_add') {
      line = `Add the ${plain(args['type'])} step "${plain(args['name'])}" after ${step(args['after_step_id'])}${wayOut(args)}`;
      if (args['assignees']) line += `, handled by ${people(args['assignees'])}`;
      if (args['settings']) line += ` [${settings(args['settings'])}]`;
    } else if (tool.name === 'workflow_step_update') {
      const what: string[] = [];
      if (args['name'] !== undefined) what.push(`new name: "${plain(args['name'])}"`);
      if (args['settings']) what.push(settings(args['settings']));
      line = `Change ${step(args['step_id'])}: ${what.join(', ') || 'nothing'}`;
    } else if (tool.name === 'workflow_step_move') {
      line = `Move ${step(args['step_id'])} after ${step(args['after_step_id'])}${wayOut(args)}`;
    } else if (tool.name === 'workflow_connect') {
      line = `Send "${plain(args['way_out'])}" of ${step(args['from_step_id'])} to ${step(args['to_step_id'])}`;
      const old = byId.get(String(args['from_step_id']))?.ways_out?.find((w) => w.way_out?.toLowerCase() === String(args['way_out']).toLowerCase());
      if (old?.to_step_id) line += ` (instead of ${step(old.to_step_id)})`;
    } else if (tool.name === 'workflow_disconnect') {
      const from = steps.find((x) => x.ways_out?.some((w) => w.connection_id === args['connection_id']));
      const way = from?.ways_out?.find((w) => w.connection_id === args['connection_id']);
      line = way
        ? `Remove the "${plain(way.way_out)}" connection from ${step(from!.step_id)} to ${step(way.to_step_id)}`
        : `Remove the connection with id ${plain(args['connection_id'])} (not in the workflow now)`;
    } else if (tool.name === 'workflow_step_assignees_set') {
      const before = now(args['step_id']);
      line = `Set who acts on ${step(args['step_id'])}: ${people(args['assignees'])}${before ? ` (replaces ${before})` : ''}`;
    } else {
      line = `${tool.name}: ${plain(args, 200)}`;
    }
    return `${i + 1}. ${line}`;
  });
}

const settingsOf = (args: Record<string, unknown>) => (args['settings'] ?? {}) as { workflow_id?: unknown; markdown?: unknown; url?: unknown };

/**
 * There is no in-memory check for portals, so the obvious mistakes are found here, and the workflows named by new pages are
 * read so that the person sees their names. The API checks everything again when the change is made.
 */
async function checkPortal(deps: BatchDeps, ctx: CallContext, design: Design, items: Change[]): Promise<ToolError | undefined> {
  const pages = new Map((design.pages ?? []).map((p) => [p.page_id, p]));
  design.workflow_names = new Map();
  for (const [i, { tool, args }] of items.entries()) {
    const at = `Change ${i + 1}`;
    for (const key of ['page_id', 'after_page_id']) {
      const value = args[key];
      if (value && !isRef(value) && !pages.has(String(value))) return invalid(`${at}: there is no page ${plain(value)} in the portal. Nothing was changed.`);
    }
    if (tool.name !== 'portal_page_add' && tool.name !== 'portal_page_update') continue;

    const settings = args['settings'] ? settingsOf(args) : undefined;
    let kind: unknown = args['kind'];
    if (tool.name === 'portal_page_update') {
      const ref = args['page_id'];
      kind = isRef(ref) ? items[ref.from_call - 1]?.args['kind'] : pages.get(String(ref))?.kind;
    } else if (kind !== 'start_request' && !args['title']) {
      return invalid(`${at}: give the page a title.`);
    }
    if (!settings) continue;
    if (kind === 'content' && !settings.markdown) return invalid(`${at}: settings.markdown is needed.`);
    if (kind === 'link' && !/^https:\/\/\S+$/i.test(String(settings.url ?? ''))) return invalid(`${at}: the link must be an https address.`);
    if (kind !== 'start_request') continue;
    const workflow = settings.workflow_id;
    if (typeof workflow !== 'string' || !workflow) return invalid(`${at}: settings.workflow_id is needed.`);
    const read = await deps.api.call(ctx.caller, { method: 'GET', path: `/api/workflows/${encodeURIComponent(workflow)}/design`, tool: 'workflow_design_get', retryRead: true, signal: ctx.signal });
    if (!read.ok) return apiError(read);
    const name = (read.body as Design | undefined)?.name;
    if (!name) return invalid(`${at}: the workflow ${plain(workflow)} has no name to show. Add this page on its own.`);
    design.workflow_names.set(workflow, name);
  }
  return undefined;
}

/** One numbered line per portal change, with page titles and workflow names in place of ids. Links and text are shown. */
export function describePortalChanges(design: Design, items: Change[]): string[] {
  const titles = new Map((design.pages ?? []).map((p) => [p.page_id, p.title]));
  const page = (value: unknown): string => {
    if (!isRef(value)) return `"${plain(titles.get(String(value)))}"`;
    const made = items[value.from_call - 1]?.args ?? {};
    const title = made['title'] ?? design.workflow_names?.get(String(settingsOf(made).workflow_id));
    return `"${plain(title)}" (new in change ${value.from_call})`;
  };
  const content = (args: Record<string, unknown>): string => {
    if (!args['settings']) return '';
    const { markdown, url, workflow_id } = settingsOf(args);
    const parts: string[] = [];
    if (workflow_id) {
      const name = design.workflow_names?.get(String(workflow_id));
      if (name) parts.push(`starts the workflow "${plain(name)}"`);
    }
    if (url) parts.push(`link: ${plain(url, 2000)}`);
    if (markdown) {
      const length = String(markdown).length;
      parts.push(`text${length > 1000 ? ` (first 1000 of ${length} characters)` : ''}: "${plain(markdown, 1000)}"`);
    }
    return parts.join(', ');
  };

  return items.map(({ tool, args }, i) => {
    let line: string;
    if (tool.name === 'portal_page_add') {
      const kind = args['kind'] === 'start_request' ? 'start-a-request' : plain(args['kind']);
      line = `Add a ${kind} page${args['title'] ? ` "${plain(args['title'])}"` : ''}`;
      line += args['after_page_id'] ? ` after ${page(args['after_page_id'])}` : ' at the end';
      line += `: ${content(args)}`;
    } else if (tool.name === 'portal_page_update') {
      const what = [args['title'] !== undefined ? `new title: "${plain(args['title'])}"` : '', content(args)].filter(Boolean);
      line = `Change the page ${page(args['page_id'])}: ${what.join(', ') || 'nothing'}`;
    } else if (tool.name === 'portal_page_move') {
      line = `Move the page ${page(args['page_id'])} ${args['after_page_id'] ? `after ${page(args['after_page_id'])}` : 'to the top'}`;
    } else if (tool.name === 'portal_update') {
      const what: string[] = [];
      if (args['name'] !== undefined) what.push(`new name: "${plain(args['name'])}"`);
      for (const [k, v] of Object.entries((args['theme'] ?? {}) as Record<string, unknown>)) what.push(`${plain(k)}: ${plain(v, 200)}`);
      line = `Change the portal: ${what.join(', ') || 'nothing'}`;
    } else {
      line = `${tool.name}: ${plain(args, 200)}`;
    }
    return `${i + 1}. ${line}`;
  });
}

/** One numbered line per agent save. A section save replaces the whole section, so the line says so and shows what goes in. */
export function describeAgentChanges(_design: Design, items: Change[]): string[] {
  const shown = (v: unknown, max: number): string => {
    const text = typeof v === 'string' ? v : JSON.stringify(v);
    return `${text.length > max ? ` (first ${max} of ${text.length} characters)` : ''}: ${plain(text, max)}`;
  };
  const value = (v: unknown): string => {
    const names = Array.isArray(v) ? v.map((x) => (x as { name?: unknown })?.name) : [];
    if (names.length && names.every((n) => typeof n === 'string')) return `, now ${names.length} item(s): ${plain(names.join(', '), 400)}. Content${shown(v, 600)}`;
    return shown(v, 1000);
  };
  return items.map(({ tool, args }, i) => {
    let line: string;
    if (tool.name === 'agent_section_set') {
      line = `Replace the whole ${plain(args['section'])} section${value(args['value'])}`;
    } else if (tool.name === 'agent_tool_set') {
      line = `Save the ${plain(args['kind'])} tool "${plain(args['name'])}"${args['required'] ? ' (required)' : ''}${shown(args['tool'], 600)}`;
    } else {
      line = `${tool.name}: ${plain(args, 200)}`;
    }
    return `${i + 1}. ${line}`;
  });
}

/** By toolset. */
const SUBJECTS: Record<string, Subject> = {
  forms: {
    noun: 'form',
    idInput: 'form_id',
    base: (id) => `/api/forms/${encodeURIComponent(id)}/design`,
    readTool: 'form_design_get',
    dryRun: { tool: 'form_validate', op: (tool) => tool.replace(/^form_/, '') },
    facts: (d, id) => ({ name: d.name ?? id, published_workflows: d.published_workflows ?? '' }),
    liveSentence: (f) => `the form "${plain(f['name'])}", used by published workflows (${plain(f['published_workflows'], 200)}), so people see each change at once.`,
    describe: describeChanges,
  },
  workflow_design: {
    noun: 'workflow',
    idInput: 'workflow_id',
    base: (id) => `/api/workflows/${encodeURIComponent(id)}/design`,
    readTool: 'workflow_design_get',
    dryRun: { tool: 'workflow_validate', op: (tool) => (tool === 'workflow_step_assignees_set' ? 'assignees_set' : tool.replace(/^workflow_/, '')) },
    facts: (d, id) => ({ name: d.name ?? id, open_requests: d.open_requests ?? null }),
    liveSentence: (f) => `the published workflow "${plain(f['name'])}" (${f['open_requests'] ?? 'unknown'} open requests), so new requests follow each change at once.`,
    describe: describeWorkflowChanges,
  },
  portals: {
    noun: 'portal',
    idInput: 'portal_id',
    base: (id) => `/api/portals/${encodeURIComponent(id)}`,
    readTool: 'portal_get',
    refuse: (tool, args) =>
      tool === 'portal_update' && ('audience' in args || 'slug' in args)
        ? 'changing who can reach the portal (audience) or its short name (slug) is done on its own, not in a batch.'
        : undefined,
    check: checkPortal,
    facts: (d, id) => ({ name: d.name ?? id, url: d.url ?? '', reach: d.reach ?? '' }),
    liveSentence: (f) => `the published portal "${plain(f['name'])}" at ${plain(f['url'], 300)}, so visitors see each change at once. ${plain(f['reach'], 200)}`,
    describe: describePortalChanges,
  },
  agents: {
    noun: 'agent',
    idInput: 'slug',
    base: (slug) => `/api/agent-builder/agents/${encodeURIComponent(slug)}`,
    readTool: 'agent_get',
    isLive: (d) => d.save?.mode === 'live',
    unaskedHeaders: { 'x-expect-save-mode': 'draft' },
    refuse: (_tool, args) => (args['section'] === 'starter_update' ? 'taking a starter agent update is done on its own, not in a batch.' : undefined),
    facts: (d, slug) => ({ name: d.name ?? slug, used_by: d.used_by?.count ?? null }),
    liveSentence: (f) =>
      `the agent "${plain(f['name'])}" straight to live: the evaluation gate is off, so the ${f['used_by'] ?? 'unknown number of'} workflows that use it run each change at once.`,
    describe: describeAgentChanges,
  },
};

export async function runBatch(deps: BatchDeps, input: Record<string, unknown>, ctx: CallContext): Promise<ExecResult> {
  const now = deps.now ?? Date.now;
  const parsed = parse(deps, ctx, input);
  if ('error' in parsed) return fail(parsed.error);
  const { subject, id: targetId, items } = parsed;
  const { noun } = subject;
  const base = subject.base(targetId);

  const readDesign = () => deps.api.call(ctx.caller, { method: 'GET', path: base, tool: subject.readTool, retryRead: true, signal: ctx.signal });
  const read = await readDesign();
  if (!read.ok) return fail(apiError(read));
  const design = (read.body ?? {}) as Design;
  if (design.etag && design.etag !== parsed.etag) {
    return fail(toolError(409, 'stale_etag', `The ${noun} changed since you read it. Read it again and rebuild the batch. Nothing was changed.`));
  }

  const wrong = await subject.check?.(deps, ctx, design, items);
  if (wrong) return fail(wrong);

  // Try the changes in memory, up to the first one that needs an id which does not exist yet.
  const { dryRun } = subject;
  const dry: Record<string, unknown>[] = [];
  for (const { tool, args } of items) {
    if (!dryRun || Object.values(args).some(isRef)) break;
    dry.push({ op: dryRun.op(tool.name), ...args });
  }
  if (dryRun && dry.length) {
    const checked = await deps.api.call(ctx.caller, { method: 'POST', path: `${base}/validate`, body: { changes: dry }, tool: dryRun.tool, signal: ctx.signal });
    if (!checked.ok) return fail(apiError(checked));
    const issues = (checked.body as { issues?: { text?: string; severity?: string }[] } | undefined)?.issues ?? [];
    // A workflow change that cannot be applied is refused above. A form answers its issues: only what these changes break counts.
    const broken = issues.find((x) => x.severity !== 'warning' && /^Change \d+ /.test(x.text ?? ''));
    if (broken) return fail(invalid(`${broken.text} Nothing was changed.`));
  }

  const signed = input['calls'];
  let approval: string | undefined;
  const isLive = (d: Design | undefined): boolean => (subject.isLive ? !!d && subject.isLive(d) : !!d?.live);
  if (isLive(design)) {
    const facts = subject.facts(design, targetId);
    const factsHash = sha256Hex(canonicalJson(facts));
    const token = { secret: deps.secret, key: ctx.caller.key, tool: BATCH_TOOL, args: signed, factsHash };
    const title = typeof input['title'] === 'string' && input['title'] ? `The assistant calls this "${plain(input['title'])}". ` : '';
    const summary = [
      `${title}${items.length} change(s) to ${subject.liveSentence(facts)}`,
      ...subject.describe(design, items),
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
    // Nobody approved a live change: look again before each later write, so something published meanwhile is not changed silently.
    if (!approval && i > 0) {
      const again = await readDesign();
      if (!again.ok || isLive(again.body as Design | undefined)) {
        stopped = again.ok ? `${noun}_became_live` : `could_not_check_${noun}`;
        break;
      }
    }
    const failure = (e: ToolError) => ({ change: i + 1, tool: tool.name, error: e.error, message: e.message, status: e.status });
    const resolved = Object.fromEntries(Object.entries(args).map(([k, v]) => [k, isRef(v) ? created[v.from_call - 1] : v]));
    if (Object.values(resolved).some((v) => v === undefined)) {
      failed = failure(toolError(409, 'missing_new_id', `An earlier change did not answer with the new id. Read the ${noun} again.`));
      break;
    }
    const built = buildRequest(deps.catalog.meta(tool), { [subject.idInput]: targetId, ...resolved });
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
      headers: { ...(approval ? {} : subject.unaskedHeaders), 'if-match': etag, 'idempotency-key': idempotencyKey(ctx.caller.key, tool.name, { [subject.idInput]: targetId, etag, ...resolved }, approval) },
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
