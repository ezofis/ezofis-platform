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
  /** `{route_name: input_name}`. */
  rename_params?: Record<string, string>;
  /** Never shown to the model and never sent (e.g. tenantId). */
  hidden_params?: string[];
  confirm_summary?: string;
  confirm_facts?: (string | FactSpec)[];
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
}

export interface CatalogFile {
  version: string;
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
const SAFETIES: Safety[] = ['read', 'test', 'draft', 'draft_or_live', 'live_if', 'live', 'destructive'];
const CONFIRMS: ConfirmRule[] = ['never', 'always', 'if_live'];

export class Catalog {
  readonly tools: CatalogTool[];
  readonly byName: Map<string, CatalogTool>;
  readonly toolsets: ToolsetInfo[];
  readonly polls: Record<string, PollSpec>;
  readonly version: string;

  constructor(file: CatalogFile) {
    const problems = validateCatalog(file);
    if (problems.length) throw new Error('tools.json is not valid:\n- ' + problems.join('\n- '));
    this.version = file.version;
    this.tools = file.tools;
    this.byName = new Map(file.tools.map((t) => [t.name, t]));
    this.polls = file.polls ?? {};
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
    if (m.confirm !== 'never' && !m.confirm_summary) problems.push(`${where}: confirm_summary required`);
    const props = (t.inputSchema?.properties ?? {}) as Record<string, unknown>;
    for (const hidden of m.hidden_params ?? []) if (hidden in props) problems.push(`${where}: hidden param ${hidden} is in inputSchema`);
    if (/tenant/i.test(Object.keys(props).join(','))) problems.push(`${where}: no tenant parameter may be shown (design principle 6)`);
    for (const p of m.path_params ?? []) {
      if (!m.route.includes(`{${p}}`)) problems.push(`${where}: path param ${p} not in route`);
    }
    if (m.poll && !file.polls?.[m.poll]) problems.push(`${where}: poll kind ${m.poll} has no entry in "polls"`);
  }
  return problems;
}
