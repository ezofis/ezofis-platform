import { readFileSync } from 'node:fs';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';

/** Safety classes (design section 5.3). */
export type Safety = 'read' | 'test' | 'draft' | 'draft_or_live' | 'live_if' | 'live' | 'destructive';
/** never: no confirmation; always: every time; if_live: when `live_check` says the target is live. */
export type ConfirmRule = 'never' | 'always' | 'if_live';

/** A read call made before asking the person: its answer becomes `facts.<as>`. */
export interface FactSpec {
  as: string;
  /** `GET /api/workflows/{id}`; `{x}` is filled from the tool's route parameters. */
  route: string;
  /** Dotted paths kept from the answer (the rest is dropped), so figures that move on their own (last run, counts) do not change the facts. */
  fields?: string[];
}

/** How the server decides whether an `if_live` call is live (draft_or_live, live_if). */
export interface LiveCheck {
  /** `GET /api/agent-builder/agents/{slug}/draft/settings`. */
  route: string;
  /** Dotted path in the answer, e.g. `mode`. */
  field: string;
  /** Values of `field` that mean "live". */
  live_values: unknown[];
}

/** `_meta["ezofis/mcp"]` of a generated tool: everything the executor needs (design section 5.1). */
export interface ToolMeta {
  method: string;
  /** Route template, e.g. `/api/workflows/{id}/start/json`. */
  route: string;
  toolset: string;
  safety: Safety;
  confirm: ConfirmRule;
  idempotency?: 'required' | 'supported' | 'none';
  /** Route parameter names; the input name may differ through `rename_params`. */
  path_params?: string[];
  query_params?: string[];
  /** When set, this one input is sent as the whole JSON body. */
  body_param?: string;
  /** When set, only these inputs go to the JSON body (S2 `body.mode: fields`); others are dropped. */
  body_fields?: string[];
  /** The route has no body (S2 `body: null`): inputs that are not path or query parameters are dropped. */
  no_body?: boolean;
  /**
   * Agent Builder tools (#616 section 2): path parts come from the input of the same name, `{a|b}` from the input whose
   * value is one of the choices (`kind: table` → `tables`), `{id}` from the one required `*_id` input when there is no `id`.
   */
  agent_builder_rules?: boolean;
  /** After the person confirms, this body field is set to true (#616: `agent_use_attach` sends `confirmLive`). */
  confirm_body_flag?: string;
  /** The manifest's own confirm word (`when_save_is_live`, `when_target_is_live`, …), kept for describe. */
  confirm_rule?: string;
  source?: 'openapi' | 'agent-builder' | 'fixture' | 'guided';
  /** `{route_name: input_name}`. */
  rename_params?: Record<string, string>;
  /** Never shown to the model and never sent (e.g. tenantId). */
  hidden_params?: string[];
  confirm_summary?: string;
  /** May be one change of an `ezofis_batch` list. Off unless the definition says so. */
  batch?: boolean;
  confirm_facts?: (string | FactSpec)[];
  /** The change can be undone (for example a delete that keeps the data): its summary does not start with "This cannot be undone." */
  recoverable?: boolean;
  /** Refuse before asking when a confirm fact has one of these values (`field` is a dotted path into the fact `fact`). */
  refuse_when?: { fact: string; field: string; values: unknown[]; message: string };
  /** Dotted path into the confirm facts whose value is sent as `If-Match` (#616 G-13: publish exactly the head the person was shown). */
  if_match_fact?: string;
  live_check?: LiveCheck;
  /** Job kind (see `polls`) the answer can be waited on with `job_wait`. */
  poll?: string | null;
  uses_model_tokens?: boolean;
  admin_only?: boolean;
  /** Agent Builder action the person needs (view, create, edit, delete, approve, export, manage). */
  required_action?: string;
  /** Response paths holding text written by other people (design 11.1), e.g. `items[].comment`. */
  untrusted_paths?: string[];
  tags?: string[];
  example?: Record<string, unknown>;
}

export interface CatalogTool extends Tool {
  _meta: Tool['_meta'] & { 'ezofis/mcp': ToolMeta };
}

/** A status route that `job_wait` polls (design section 10.2). */
export interface PollSpec {
  /** `GET /api/agent-builder/agents/{slug}/evaluations/{id}`; `{id}` is the job id, others come from `params`. */
  route: string;
  state_field: string;
  done_states: string[];
  progress_field?: string;
  total_field?: string;
  description?: string;
}

export interface ToolsetInfo {
  name: string;
  title: string;
  description: string;
  default_on: boolean;
  /** From the manifest: `ready` or `seeded`. */
  status?: string;
}

export interface CatalogFile {
  version: string | number;
  toolsets?: ToolsetInfo[];
  tools: CatalogTool[];
  polls?: Record<string, PollSpec>;
}

/** Toolsets of design section 5.5; a catalogue may add its own `toolsets` list. */
export const DEFAULT_TOOLSETS: ToolsetInfo[] = [
  { name: 'account', title: 'Account', description: 'Who am I, notifications, my keys and usage, support tickets.', default_on: true },
  { name: 'agents', title: 'Agents', description: 'Build, test, evaluate and publish AI agents (Agent Builder).', default_on: true },
  { name: 'requests', title: 'Requests', description: 'Start requests, work the inbox, approve, comment, attach.', default_on: false },
  { name: 'documents', title: 'Documents', description: 'Repositories, folders, upload, search, metadata, sharing, retention.', default_on: false },
  { name: 'workflow_design', title: 'Workflow design', description: 'Create and change workflows step by step, validate, publish.', default_on: false },
  { name: 'forms', title: 'Forms', description: 'Use forms (entries, lookups) and build them field by field.', default_on: false },
  { name: 'portals', title: 'Portals', description: 'Build and publish portals.', default_on: false },
  { name: 'sign', title: 'Sign requests', description: 'Send documents for signature and follow them.', default_on: false },
  { name: 'connectors', title: 'Connectors', description: 'Outside systems and email intake.', default_on: false },
  { name: 'reports', title: 'Reports and dashboards', description: 'Reports, AI reports, dashboards, PDF templates.', default_on: false },
  { name: 'admin', title: 'Admin', description: 'Users, roles, groups, menus, logs, credits, licence, sandbox (administrators).', default_on: false },
];

const NAME = /^[a-z][a-z0-9_]*$/;
/** Agent saves that may go in `ezofis_batch`: they share the agent's ETag. Data tables each have their own. */
const BATCHABLE_AGENT_SAVES = new Set(['agent_section_set', 'agent_tool_set']);

const SAFETIES: Safety[] = ['read', 'test', 'draft', 'draft_or_live', 'live_if', 'live', 'destructive'];
const CONFIRMS: ConfirmRule[] = ['never', 'always', 'if_live'];

export class Catalog {
  readonly tools: CatalogTool[];
  readonly byName: Map<string, CatalogTool>;
  readonly toolsets: ToolsetInfo[];
  readonly polls: Record<string, PollSpec>;
  readonly version: string;
  /** Tools the server cannot run yet: no single API route (e.g. #616 `agent_get`, composed of three reads; slice S7). */
  readonly skipped: { name: string; reason: string }[];
  /** Hints dropped at load (a `poll` kind job_wait does not know). The tool still runs; only the "use job_wait" hint is gone. */
  readonly warnings: string[];

  constructor(raw: CatalogFile) {
    const normalized = normalizeCatalog(raw);
    this.skipped = [];
    this.warnings = [];
    const runnable = (normalized.tools ?? []).filter((t) => {
      const route = t?._meta?.['ezofis/mcp']?.route;
      if (typeof route === 'string' && !route.startsWith('/api/')) {
        this.skipped.push({ name: t.name, reason: `no single API route (${route})` });
        return false;
      }
      return true;
    });
    for (const t of runnable) {
      const m = t?._meta?.['ezofis/mcp'];
      if (m?.poll && !normalized.polls?.[m.poll] && !DEFAULT_POLLS[m.poll]) {
        this.warnings.push(`${t.name}: poll kind ${m.poll} is unknown to job_wait; hint dropped`);
        delete m.poll;
      }
    }
    const file = { ...normalized, tools: runnable };
    const problems = validateCatalog(file);
    if (problems.length) throw new Error('tools.json is not valid:\n- ' + problems.join('\n- '));
    this.version = String(file.version);
    this.tools = file.tools;
    this.byName = new Map(file.tools.map((t) => [t.name, t]));
    this.polls = { ...DEFAULT_POLLS, ...(file.polls ?? {}) };
    const known = new Map((file.toolsets ?? DEFAULT_TOOLSETS).map((t) => [t.name, t]));
    // A toolset used by a tool but not described gets a plain entry.
    for (const t of file.tools) {
      const ts = t._meta['ezofis/mcp'].toolset;
      if (!known.has(ts)) known.set(ts, { name: ts, title: ts, description: '', default_on: false });
    }
    this.toolsets = [...known.values()];
  }

  static fromFile(path: string): Catalog {
    return new Catalog(JSON.parse(readFileSync(path, 'utf8')) as CatalogFile);
  }

  meta(tool: CatalogTool): ToolMeta {
    return tool._meta['ezofis/mcp'];
  }

  toolsIn(toolset: string): CatalogTool[] {
    return this.tools.filter((t) => this.meta(t).toolset === toolset);
  }

  defaultToolsets(): string[] {
    return this.toolsets.filter((t) => t.default_on).map((t) => t.name);
  }
}

/** Shape checks that keep a broken catalogue out of the image (the generator has its own, stricter checks). */
export function validateCatalog(file: CatalogFile): string[] {
  const problems: string[] = [];
  if (!file || !Array.isArray(file.tools)) return ['"tools" must be an array'];
  const seen = new Set<string>();
  for (const t of file.tools) {
    const m = t?._meta?.['ezofis/mcp'];
    const where = `tool ${t?.name ?? '?'}`;
    if (!t?.name || !NAME.test(t.name) || t.name.length > 64) problems.push(`${where}: name must match ${NAME} and be 64 characters or less`);
    if (seen.has(t.name)) problems.push(`${where}: duplicate name`);
    seen.add(t.name);
    if (t.name?.startsWith('ezofis_') || t.name === 'job_wait') problems.push(`${where}: name is reserved for core tools`);
    if (!t.inputSchema || t.inputSchema.type !== 'object') problems.push(`${where}: inputSchema must be an object schema`);
    if (!m) {
      problems.push(`${where}: _meta["ezofis/mcp"] missing`);
      continue;
    }
    if (!m.method || !m.route?.startsWith('/api/')) problems.push(`${where}: method and an /api/ route are required`);
    if (!SAFETIES.includes(m.safety)) problems.push(`${where}: unknown safety ${m.safety}`);
    if (!CONFIRMS.includes(m.confirm)) problems.push(`${where}: unknown confirm ${m.confirm}`);
    if (['live', 'destructive'].includes(m.safety) && m.confirm !== 'always') problems.push(`${where}: ${m.safety} tools must confirm always`);
    if (m.safety !== 'read' && m.safety !== 'test' && m.safety !== 'draft' && m.confirm === 'never') problems.push(`${where}: ${m.safety} tools need confirmation`);
    const props = (t.inputSchema?.properties ?? {}) as Record<string, unknown>;
    for (const hidden of m.hidden_params ?? []) if (hidden in props) problems.push(`${where}: hidden param ${hidden} is in inputSchema`);
    if (/tenant/i.test(Object.keys(props).join(','))) problems.push(`${where}: no tenant parameter may be shown (design principle 6)`);
    for (const p of m.path_params ?? []) {
      if (!m.route.includes(`{${p}}`)) problems.push(`${where}: path param ${p} not in route`);
    }
    if (m.confirm !== 'never' && (props['confirm'] as { type?: string } | undefined)?.type !== 'string') {
      problems.push(`${where}: confirming tools take confirm as the token string`);
    }
    if (m.poll && !file.polls?.[m.poll] && !DEFAULT_POLLS[m.poll]) problems.push(`${where}: poll kind ${m.poll} has no entry in "polls"`);
  }
  return problems;
}

/** Status routes of design section 10.2 that `job_wait` knows without the manifest naming them. The catalogue may override. */
export const DEFAULT_POLLS: Record<string, PollSpec> = {
  evaluation: {
    route: 'GET /api/agent-builder/agents/{slug}/evaluations/{id}',
    state_field: 'evaluation.state',
    done_states: ['completed', 'failed', 'cancelled', 'stopped'],
    progress_field: 'evaluation.progress.done',
    total_field: 'evaluation.progress.total',
    description: 'Agent evaluation (params: slug).',
  },
  test_run: { route: 'GET /api/agent-builder/runs/{id}', state_field: 'status', done_states: ['completed', 'failed'], description: 'Agent test run.' },
  bulk_upload: { route: 'GET /api/uploadAndIndex/bulkUpload/jobs/{id}', state_field: 'status', done_states: ['done', 'failed', 'completed'], description: 'Bulk upload and OCR indexing.' },
  ap_agent_job: { route: 'GET /api/workflows/ap-agent/jobs/{id}', state_field: 'status', done_states: ['done', 'failed', 'completed'], description: 'AP agent job on a request.' },
  agent_run: {
    route: 'GET /api/Workflows/{workflowId}/instances/{id}/agent-runs/live',
    state_field: 'status',
    done_states: ['finished', 'completed', 'done', 'failed'],
    description: 'Agent run on a request (id: the request instance id; params: workflowId).',
  },
  storage_switch: {
    route: 'GET /api/repositories/{id}/storage/switch',
    state_field: 'status',
    done_states: ['done', 'failed', 'completed'],
    description: 'Moving a repository to other storage (id: the repository id).',
  },
  sandbox_job: { route: 'GET /api/sandbox/job', state_field: 'status', done_states: ['done', 'failed', 'completed'], description: 'Sandbox create or push (id is ignored).' },
  upload: {
    route: 'GET /api/files/uploads/{id}',
    state_field: 'state',
    done_states: ['received', 'finished', 'expired', 'rejected', 'cancelled'],
    progress_field: 'chunks.received',
    total_field: 'chunks.total',
    description: 'A file upload until its bytes arrived (id: the upload_id).',
  },
};

export const CONFIRM_INPUT = {
  type: 'string',
  description:
    "The confirm_token from this tool's needs_confirmation answer. Send it only after the person agreed to that summary; any other change to the input needs a new summary.",
};

const AB_ACTIONS = new Set(['view', 'create', 'edit', 'delete', 'approve', 'export', 'manage']);

interface S2Param {
  name: string;
  in: 'path' | 'query';
  api_name?: string;
}
interface S2Body {
  mode: 'fields' | 'whole';
  fields?: string[];
  name?: string;
}

/**
 * Accepts the S2 generator's format (`contracts/mcp/generated/tools.json`: `params`, `body`, `confirm` words of #616,
 * toolsets with `summary`/`default`) as well as the fixture format, and turns both into `ToolMeta`.
 * Also makes `confirm` the token string on every confirming tool (#616's boolean is amended by design 5.4).
 */
export function normalizeCatalog(file: CatalogFile): CatalogFile {
  if (!file || !Array.isArray(file.tools)) return file;
  const toolsets = file.toolsets?.map((t) => {
    const r = t as ToolsetInfo & { summary?: string; default?: boolean };
    return { name: r.name, title: r.title ?? r.name, description: r.description ?? r.summary ?? '', default_on: r.default_on ?? r.default ?? false, ...(r.status ? { status: r.status } : {}) };
  });
  const tools = file.tools.map((tool) => {
    const t = structuredClone(tool) as CatalogTool;
    const raw = (t._meta?.['ezofis/mcp'] ?? {}) as Omit<ToolMeta, 'confirm'> & { params?: S2Param[]; body?: S2Body | null; confirm: string };
    const ab = (t._meta as Record<string, unknown> | undefined)?.['ezofis/agent-builder'] as { action?: string; query_params?: string[] } | undefined;
    const m: ToolMeta = { ...raw, confirm: raw.confirm as ConfirmRule };
    delete (m as { params?: unknown }).params;
    delete (m as { body?: unknown }).body;

    if (raw.confirm === 'when_save_is_live' || raw.confirm === 'when_target_is_live') {
      m.confirm_rule = raw.confirm;
      m.confirm = 'if_live';
    }
    if (raw.params) {
      m.path_params = raw.params.filter((p) => p.in === 'path').map((p) => p.api_name ?? p.name);
      m.query_params = raw.params.filter((p) => p.in === 'query').map((p) => p.api_name ?? p.name);
      const rename = Object.fromEntries(raw.params.filter((p) => p.api_name && p.api_name !== p.name).map((p) => [p.api_name!, p.name]));
      if (Object.keys(rename).length) m.rename_params = { ...rename, ...m.rename_params };
    }
    if (raw.body !== undefined && raw.source === 'openapi') {
      if (raw.body === null) m.no_body = true;
      else if (raw.body.mode === 'whole') m.body_param = raw.body.name ?? 'body';
      else m.body_fields = raw.body.fields ?? [];
    }
    if (raw.source === 'agent-builder') {
      m.agent_builder_rules = true;
      m.query_params = m.query_params ?? ab?.query_params ?? [];
      const action = ab?.action?.split(/\s/)[0];
      if (action && AB_ACTIONS.has(action)) m.required_action = m.required_action ?? action;
      if (BATCHABLE_AGENT_SAVES.has(t.name)) {
        m.batch = true;
        t.description = `${t.description ?? ''} For two or more saves to one agent, use ezofis_batch so the person approves them once.`;
      }
      // #616: `{id}` comes from `id`; where the tool names it otherwise (agent_publish: version_id), from the one required `*_id` input.
      const props = (t.inputSchema as { properties?: Record<string, unknown> }).properties ?? {};
      const required = (t.inputSchema as { required?: string[] }).required ?? [];
      if (m.route.includes('{id}') && !('id' in props) && !m.rename_params?.['id']) {
        const ids = required.filter((r) => r.endsWith('_id'));
        if (ids.length === 1) m.rename_params = { ...m.rename_params, id: ids[0]! };
      }
      // #616 section 5: draft_or_live saves are live when the agent's gate is off.
      if (m.confirm_rule === 'when_save_is_live' && !m.live_check && m.route.includes('{slug}')) {
        m.live_check = { route: 'GET /api/agent-builder/agents/{slug}/draft/settings', field: 'mode', live_values: ['live'] };
      }
      // #616 section 5: the API refuses a live workflow without confirmLive; the server sets it only from a confirmation.
      if (m.route.endsWith('/use/attach')) m.confirm_body_flag = m.confirm_body_flag ?? 'confirmLive';
    }
    t._meta = { ...t._meta, 'ezofis/mcp': m };

    const schema = t.inputSchema as { properties?: Record<string, unknown> };
    if (m.confirm !== 'never') schema.properties = { ...(schema.properties ?? {}), confirm: CONFIRM_INPUT };
    else if (schema.properties && 'confirm' in schema.properties) {
      // A tool that never confirms has nothing to confirm.
      const { confirm: _drop, ...rest } = schema.properties;
      schema.properties = rest;
    }
    return t;
  });
  return { ...file, tools, ...(toolsets ? { toolsets } : {}) };
}
