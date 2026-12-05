import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import type { ApiClient } from './api.js';
import { BATCH_TOOL, MAX_BATCH_CALLS, runBatch } from './batch.js';
import type { Catalog, CatalogTool, Safety } from './catalog.js';
import { errorResult, mapApiError, toolError } from './errors.js';
import { successResult, type CallContext, type ExecResult, type Executor } from './executor.js';
import type { ToolFinder } from './finder.js';
import { FILE_BY_NAME, FILE_TOOLS, fileToolsOn } from './guided/files.js';
import { JOB_WAIT_DEFAULT_S, JOB_WAIT_MAX_S, jobWait } from './jobs.js';
import { activeToolsets, allowedToolsets, SHARED_TOOLSET, whyNotCallable, type EzofisSession, type SessionCache } from './session.js';

/** What the core tools need from the connection they run in. */
export interface Host {
  catalog: Catalog;
  finder: ToolFinder;
  executor: Executor;
  api: ApiClient;
  sessions: SessionCache;
  publicBase: string;
  /** Signs the confirmation tokens of ezofis_batch. */
  secret: string;
  confirmTtlMs: number;
  pollIntervalMs: number;
  /** Toolsets pinned by the connection URL (`?toolsets=`), or null. */
  pinned: string[] | null;
  setPinned(toolsets: string[] | null): void;
  notifyListChanged(): Promise<void>;
}

const ro = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

/** The core tools (design 5.6). Always listed, whatever toolsets are on. */
export const CORE_TOOLS: Tool[] = [
  {
    name: 'ezofis_session',
    title: 'Who am I in EZOFIS',
    description:
      'Call this first. Who you act as (person and organization), the environment (App or Sandbox), the key (read-only or read-write, expiry), which toolsets are on, off or not allowed, and what the person may do. Everything you do runs as this person and is checked by EZOFIS like their actions in the app.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { title: 'Who am I in EZOFIS', ...ro },
  },
  {
    name: 'ezofis_toolsets',
    title: 'List or switch toolsets',
    description:
      'Without input: the toolsets (name, title, number of tools, on or off, allowed by the organization). With enable and/or disable: switches toolsets on or off for this person (stored in EZOFIS, kept across connections) and refreshes the tool list. Tools in toolsets that are off can still be used through ezofis_call_tool.',
    inputSchema: {
      type: 'object',
      properties: {
        enable: { type: 'array', items: { type: 'string' }, description: 'Toolsets to switch on, e.g. ["documents"].' },
        disable: { type: 'array', items: { type: 'string' }, description: 'Toolsets to switch off.' },
      },
      additionalProperties: false,
    },
    annotations: { title: 'List or switch toolsets', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'ezofis_find_tools',
    title: 'Find tools',
    description:
      'Search every EZOFIS tool the person could use, including toolsets that are off, by plain words ("approve my invoices", "upload a file to a folder"). Returns names with a one-line summary, toolset, safety class and whether it is on. Then use ezofis_describe_tool for the inputs and ezofis_call_tool (or the tool itself when it is on).',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'What you want to do, in plain words.' },
        toolset: { type: 'string', description: 'Only this toolset.' },
        safety: { type: 'string', enum: ['read', 'test', 'draft', 'draft_or_live', 'live_if', 'live', 'destructive'], description: 'Only this safety class, e.g. "read".' },
        limit: { type: 'integer', minimum: 1, maximum: 25, default: 10 },
      },
      required: ['query'],
      additionalProperties: false,
    },
    annotations: { title: 'Find tools', ...ro },
  },
  {
    name: 'ezofis_describe_tool',
    title: 'Describe a tool',
    description: 'The full definition of one tool: inputs (JSON Schema), safety class, whether it asks for confirmation, related tools and an example call.',
    inputSchema: {
      type: 'object',
      properties: { name: { type: 'string', description: 'Tool name, e.g. "request_move_next".' } },
      required: ['name'],
      additionalProperties: false,
    },
    annotations: { title: 'Describe a tool', ...ro },
  },
  {
    name: 'ezofis_call_tool',
    title: 'Call any tool',
    description:
      'Calls a tool by name with its arguments, including tools in toolsets that are off. Same checks and answers as calling the tool directly, including needs_confirmation: show its summary to the person and only confirm with their agreement.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Tool name.' },
        arguments: { type: 'object', description: 'The tool\'s input, as ezofis_describe_tool shows it.', additionalProperties: true },
      },
      required: ['name'],
      additionalProperties: false,
    },
    // It may call anything, so it carries the most careful hints.
    annotations: { title: 'Call any tool', readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  },
  {
    name: BATCH_TOOL,
    title: 'Change several things, approve once',
    description:
      `Makes up to ${MAX_BATCH_CALLS} changes to one form, workflow, portal or agent and asks the person once, with one list of all of them. Use it instead of single calls whenever you have two or more changes. ` +
      'Allowed: form_panel_add, form_field_add, form_field_update, form_field_move, form_rules_set; workflow_step_add, workflow_step_update, workflow_step_move, workflow_connect, workflow_disconnect, workflow_step_assignees_set (users by e-mail, groups by name); portal_page_add, portal_page_update, portal_page_move, portal_update (name and theme only, never audience or slug); agent_section_set (not starter_update), agent_tool_set. Each call takes the inputs of that tool; give the etag in the first call only. ' +
      'A later call may use the id an earlier one creates: {"from_call": 1, "field": "field_id"} (or "panel_id", "step_id", "page_id"). Changes run in order and stop at the first failure; earlier ones stay.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', maxLength: 120, description: 'What the changes are for, in a few words.' },
        calls: {
          type: 'array',
          minItems: 1,
          maxItems: MAX_BATCH_CALLS,
          items: {
            type: 'object',
            properties: { name: { type: 'string' }, arguments: { type: 'object', additionalProperties: true } },
            required: ['name', 'arguments'],
            additionalProperties: false,
          },
        },
        confirm: { type: 'string', description: 'The confirm_token of the summary the person agreed to.' },
      },
      required: ['calls'],
      additionalProperties: false,
    },
    annotations: { title: 'Change several things, approve once', readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'job_wait',
    title: 'Wait for a background job',
    description: `Waits for long work (evaluations, test runs, uploads with OCR, sandbox pushes, storage switches, retention runs, AP agent jobs) and returns its status when it ends, or the current state with done: false after max_seconds (default ${JOB_WAIT_DEFAULT_S}, at most ${JOB_WAIT_MAX_S}); then call again. Sends progress notifications while it waits.`,
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', description: 'Job kind, as named by the tool that started it (e.g. "evaluation").' },
        id: { type: 'string', description: 'Job id from the answer of the tool that started it.' },
        params: { type: 'object', description: 'Other ids the status route needs, e.g. {"slug": "purchase-triage"}.', additionalProperties: true },
        max_seconds: { type: 'integer', minimum: 1, maximum: JOB_WAIT_MAX_S, default: JOB_WAIT_DEFAULT_S },
      },
      required: ['kind', 'id'],
      additionalProperties: false,
    },
    annotations: { title: 'Wait for a background job', ...ro },
  },
];

export const CORE_NAMES = new Set(CORE_TOOLS.map((t) => t.name));
/** #616's evaluation_wait, kept as an alias of job_wait (not listed). */
export const ALIASES: Record<string, string> = { evaluation_wait: 'job_wait' };

function ok(body: unknown, lines: string[] = []): ExecResult {
  return { result: successResult(body, lines), outcome: 'ok' };
}

function fail(status: number, error: string, message?: string): ExecResult {
  const e = toolError(status, error, message);
  return { result: errorResult(e), outcome: `error:${error}`, httpStatus: status };
}

function plainAbilities(s: EzofisSession): string[] {
  const lines = [
    s.key.scope === 'mcp' ? 'Read and change what the person can read and change in the app; changes others see need their confirmation.' : 'Read only: this key cannot change anything.',
  ];
  if (s.permissions.is_admin) lines.push('The person is an administrator of the organization.');
  if (s.permissions.agent_builder_actions.length) lines.push(`Agent Builder actions: ${s.permissions.agent_builder_actions.join(', ')}.`);
  return lines;
}

export function toolsetRows(host: Host, s: EzofisSession) {
  const allowed = allowedToolsets(host.catalog, s);
  const active = activeToolsets(host.catalog, s, host.pinned);
  return host.catalog.toolsets.map((ts) => ({
    name: ts.name,
    title: ts.title,
    description: ts.description,
    tools: host.catalog.toolsIn(ts.name).filter((t) => !whyNotCallable(host.catalog, s, t)).length,
    state: !allowed.includes(ts.name) ? 'not_allowed' : active.includes(ts.name) ? 'on' : 'off',
  }));
}

function summaryLine(t: CatalogTool): string {
  const d = (t.description ?? '').trim();
  const end = d.search(/[.!?](\s|$)/);
  return end > 0 ? d.slice(0, end + 1) : d.slice(0, 160);
}

export async function callCoreTool(host: Host, name: string, args: Record<string, unknown>, ctx: CallContext): Promise<ExecResult> {
  const s = ctx.session;
  switch (name) {
    case 'ezofis_session': {
      const rows = toolsetRows(host, s);
      return ok(
        {
          person: s.person,
          organization: s.organization,
          key: s.key,
          toolsets: rows.map(({ name: n, title, state, tools }) => ({ name: n, title, state, tools })),
          toolsets_pinned_by_url: host.pinned !== null,
          may: plainAbilities(s),
          links: { guide: 'ezofis://guide', app: host.publicBase || null },
        },
        [`You act as ${s.person.name || s.person.email} in ${s.organization.name} (${s.organization.environment}).`],
      );
    }

    case 'ezofis_toolsets': {
      const enable = Array.isArray(args['enable']) ? args['enable'].map(String) : [];
      const disable = Array.isArray(args['disable']) ? args['disable'].map(String) : [];
      if (!enable.length && !disable.length) return ok({ toolsets: toolsetRows(host, s) });
      const known = new Set(host.catalog.toolsets.map((t) => t.name));
      const unknown = [...enable, ...disable].filter((t) => !known.has(t));
      if (unknown.length) return fail(422, 'invalid', `Unknown toolsets: ${unknown.join(', ')}. Known: ${[...known].join(', ')}.`);
      const allowed = allowedToolsets(host.catalog, s);
      const refused = enable.filter((t) => !allowed.includes(t));
      if (refused.length) return fail(403, 'toolset_off_for_organization', `Switched off for the organization: ${refused.join(', ')}.`);
      const current = activeToolsets(host.catalog, s, host.pinned);
      const next = [...new Set([...current, ...enable])].filter((t) => !disable.includes(t));
      const res = await host.api.call(ctx.caller, { method: 'PUT', path: '/api/mcp/me/toolsets', body: { toolsets: next }, tool: name, signal: ctx.signal });
      if (!res.ok) {
        const e = mapApiError(res.status, res.body, res.headers.get('retry-after'));
        return { result: errorResult(e), outcome: `error:${e.error}`, httpStatus: e.status };
      }
      if (host.pinned !== null) host.setPinned(next);
      host.sessions.invalidate(ctx.caller.key);
      const fresh = await host.sessions.get(ctx.caller, name);
      await (ctx.listChanged ? ctx.listChanged() : host.notifyListChanged());
      const after = 'session' in fresh ? fresh.session : { ...s, toolsets_chosen: next };
      return ok({ toolsets: toolsetRows(host, after) }, [`Toolsets on: ${next.join(', ') || 'none'}. The tool list was refreshed.`]);
    }

    case 'ezofis_find_tools': {
      const query = String(args['query'] ?? '');
      const toolset = typeof args['toolset'] === 'string' ? args['toolset'] : undefined;
      const safety = typeof args['safety'] === 'string' ? (args['safety'] as Safety) : undefined;
      const limit = Math.min(Math.max(Number(args['limit'] ?? 10) || 10, 1), 25);
      const active = activeToolsets(host.catalog, s, host.pinned);
      const hits = host.finder.search(
        query,
        (t) => {
          const m = host.catalog.meta(t);
          return !whyNotCallable(host.catalog, s, t) && (!toolset || m.toolset === toolset) && (!safety || m.safety === safety);
        },
        limit,
      );
      const results = hits.map((h) => {
        const m = host.catalog.meta(h.tool);
        return {
          name: h.tool.name,
          title: h.tool.title ?? h.tool.name,
          summary: summaryLine(h.tool),
          toolset: m.toolset,
          safety: m.safety,
          enabled: m.toolset === SHARED_TOOLSET ? fileToolsOn(active) : active.includes(m.toolset),
          why: `matches ${h.matched.join(', ')}`,
        };
      });
      const line = results.length ? `${results.length} tools found. Tools with enabled: false work through ezofis_call_tool.` : 'No tools found. Try other words or ezofis_toolsets.';
      return ok({ query, results }, [line]);
    }

    case 'ezofis_describe_tool': {
      const toolName = String(args['name'] ?? '');
      const core = CORE_TOOLS.find((t) => t.name === toolName);
      if (core) return ok({ ...core, core: true });
      const tool = host.catalog.byName.get(toolName) ?? FILE_BY_NAME.get(toolName);
      if (!tool || whyNotCallable(host.catalog, s, tool)) return fail(404, 'unknown_tool', `No tool named "${toolName}" is available to this person. Use ezofis_find_tools.`);
      const m = host.catalog.meta(tool);
      const noun = tool.name.split('_')[0];
      const active = activeToolsets(host.catalog, s, host.pinned);
      const related = (m.toolset === SHARED_TOOLSET ? FILE_TOOLS : host.catalog.toolsIn(m.toolset))
        .filter((t) => t.name !== tool.name && t.name.split('_')[0]?.replace(/s$/, '') === noun?.replace(/s$/, '') && !whyNotCallable(host.catalog, s, t))
        .map((t) => t.name)
        .slice(0, 10);
      return ok({
        name: tool.name,
        title: tool.title,
        description: tool.description,
        inputSchema: tool.inputSchema,
        annotations: tool.annotations,
        toolset: m.toolset,
        enabled: m.toolset === SHARED_TOOLSET ? fileToolsOn(active) : active.includes(m.toolset),
        safety: m.safety,
        confirm: m.confirm,
        uses_model_tokens: m.uses_model_tokens ?? false,
        waits_with: m.poll ? { tool: 'job_wait', kind: m.poll } : null,
        related,
        example: m.example ?? null,
      });
    }

    case BATCH_TOOL:
      return runBatch({ api: host.api, catalog: host.catalog, secret: host.secret, confirmTtlMs: host.confirmTtlMs }, args, ctx);

    case 'job_wait':
      return jobWait({ api: host.api, catalog: host.catalog, pollIntervalMs: host.pollIntervalMs }, args, ctx);

    default:
      return fail(404, 'unknown_tool');
  }
}
