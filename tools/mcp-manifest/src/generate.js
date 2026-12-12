// Joins the reviewed manifest (contracts/mcp/toolsets/*.yaml + excluded.yaml) with the API's OpenAPI
// document and the controllers, checks it, and builds:
//   contracts/mcp/generated/tools.json   the MCP tool catalogue (read by services/mcp)
//   contracts/mcp/generated/routes.json  the allow-list the API middleware reads for MCP keys
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { scanControllers } from './controllers.js';
import { normalizeRoute, parseRouteKey } from './routes.js';
import { makeResolver } from './schema.js';

export const SAFETY = ['read', 'test', 'draft', 'draft_or_live', 'live_if', 'live', 'destructive'];
export const TOOLSETS = ['account', 'agents', 'requests', 'documents', 'workflow_design', 'forms', 'portals', 'sign', 'connectors', 'reports', 'admin'];
export const STATUS = ['ready', 'seeded'];
const CONFIRM_REQUIRED = new Set(['live', 'live_if', 'destructive']);
const CONFIRM_RULE = {
  read: 'never',
  test: 'never',
  draft: 'never',
  draft_or_live: 'when_save_is_live',
  live_if: 'when_target_is_live',
  live: 'always',
  destructive: 'always',
};
// Never shown to the model: the organization comes from the key (D2), share tokens are for guest links.
const ALWAYS_HIDDEN = new Set(['tenantid', 'tenant_id', 'sharetoken', 'sharedtoken']);
// Words that must not appear in text shown to MCP users and their AI provider (design 5.1).
export const DENY_WORDS = ['blob', 'schema', 'hangfire', 'tenantid', 'connection string', 'staff'];
// Routes the middleware blocks for every key (design 4.2); the manifest must never include them.
const BLOCKED = [/^\/api\/auth(\/|$)/, /^\/api\/admin(\/|$)/, /^\/api\/signup(\/|$)/, /^\/hangfire/, /^\/swagger/];
const BLOCKED_KEYS = new Set(['POST /api/playground/keys']);
const NAME = /^[a-z][a-z0-9_]*$/;
// The customer areas of the public REST API (API Playground Console and reference). An included route of these toolsets is
// public by default, so a new MCP tool or agent function shows up there on its own; `public: false` keeps one private.
// Other toolsets (account, admin) are never public.
const PUBLIC_TOOLSETS = new Set(['requests', 'workflow_design', 'documents', 'forms', 'connectors', 'reports', 'sign', 'portals', 'agents']);
const ENTRY_KEYS = new Set([
  'route', 'include', 'reason', 'tool', 'tools', 'source', 'safety', 'title', 'description', 'confirm_summary', 'public',
  'confirm_facts', 'idempotency', 'hide_params', 'rename_params', 'lookup', 'poll', 'open_world', 'tags', 'uses_model_tokens',
  'untrusted_paths', 'live_check', 'etag_input', 'secret_params', 'recoverable', 'refuse_when',
]);
// What MCP clients accept as an input name.
const INPUT_NAME = /^[A-Za-z0-9_.-]{1,64}$/;
// A response path the MCP server wraps as untrusted text (design 11.1): dotted, `[]` walks arrays (`items[].comment`, `[].text`).
const UNTRUSTED_PATH = /^(?:[A-Za-z_][A-Za-z0-9_]*)?(?:\[\])?(?:\.[A-Za-z_][A-Za-z0-9_]*(?:\[\])?)*$/;
// A read the MCP server makes before asking (design 5.4): GET, a read-only POST, or a destructive route's dry run (N-16).
const FACT_ROUTE = /^(?:(?:GET|POST) \/api\/\S+|DELETE \/api\/\S+\?(?:\S+&)?dry_run=true(?:&\S*)?)$/;
const LIVE_CHECK_ROUTE = /^GET \/api\/\S+$/;

/** The name a fact is stored under, as services/mcp names it (`factSpec`): `as`, else the route's last fixed segment, singular. */
export function factName(entry) {
  if (entry && typeof entry === 'object') return entry.as;
  const route = String(entry).trim().split(/\s+/).pop().split('?')[0];
  const segments = route.split('/').filter((x) => x && !x.startsWith('{'));
  const last = segments[segments.length - 1] ?? 'fact';
  const as = last.length > 3 && last.endsWith('s') ? last.slice(0, -1) : last;
  return as.replace(/[^A-Za-z0-9_]/g, '_');
}

export function findRoot(start = process.cwd()) {
  let dir = path.resolve(start);
  while (!fs.existsSync(path.join(dir, 'contracts', 'mcp', 'toolsets'))) {
    const up = path.dirname(dir);
    if (up === dir) throw new Error('contracts/mcp/toolsets not found above ' + start);
    dir = up;
  }
  return dir;
}

export function paths(root) {
  return {
    toolsets: path.join(root, 'contracts/mcp/toolsets'),
    excluded: path.join(root, 'contracts/mcp/excluded.yaml'),
    openapi: path.join(root, 'contracts/mcp/generated/openapi.json'),
    tools: path.join(root, 'contracts/mcp/generated/tools.json'),
    routes: path.join(root, 'contracts/mcp/generated/routes.json'),
    agentBuilder: path.join(root, 'contracts/agent-builder/mcp-tools.json'),
    controllers: path.join(root, 'services/api/src/Api/Controllers'),
    // The API embeds its own copy (Docker builds only see services/api); kept equal once it exists.
    apiRoutesCopy: path.join(root, 'services/api/src/Api/Services/Mcp/routes.json'),
  };
}

function readYaml(file, errors) {
  try {
    return YAML.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    errors.push(`${rel(file)}: not valid YAML: ${e.message}`);
    return null;
  }
}

let ROOT = '';
const rel = (f) => path.relative(ROOT, f).replace(/\\/g, '/');

/** Loads every manifest file: [{ file, toolset, meta, entries }] */
export function loadManifest(p, errors) {
  const files = [];
  for (const name of fs.readdirSync(p.toolsets).filter((f) => f.endsWith('.yaml')).sort()) {
    const file = path.join(p.toolsets, name);
    const doc = readYaml(file, errors);
    if (!doc) continue;
    const toolset = name.replace(/\.yaml$/, '');
    if (doc.toolset !== toolset) errors.push(`${rel(file)}: "toolset: ${doc.toolset}" must match the file name (${toolset})`);
    if (!TOOLSETS.includes(toolset)) errors.push(`${rel(file)}: unknown toolset "${toolset}" (known: ${TOOLSETS.join(', ')})`);
    if (!STATUS.includes(doc.status)) errors.push(`${rel(file)}: status must be one of ${STATUS.join(', ')}`);
    for (const k of ['title', 'summary']) if (!doc[k]) errors.push(`${rel(file)}: "${k}" is required`);
    if (typeof doc.default !== 'boolean') errors.push(`${rel(file)}: "default" must be true or false`);
    files.push({ file, toolset, meta: doc, entries: Array.isArray(doc.routes) ? doc.routes : [] });
  }
  for (const t of TOOLSETS) if (!files.some((f) => f.toolset === t)) errors.push(`contracts/mcp/toolsets/${t}.yaml is missing`);
  const ex = readYaml(p.excluded, errors);
  if (ex) {
    files.push({ file: p.excluded, toolset: null, meta: { status: 'excluded' }, entries: Array.isArray(ex.routes) ? ex.routes : [] });
    for (const e of ex.routes ?? []) if (e.include !== false) errors.push(`${rel(p.excluded)}: ${e.route}: every route in excluded.yaml must have include: false`);
  }
  return files;
}

function openapiIndex(openapi) {
  const ops = new Map();
  for (const [p, item] of Object.entries(openapi.paths ?? {})) {
    for (const [m, op] of Object.entries(item)) {
      if (!['get', 'post', 'put', 'patch', 'delete'].includes(m)) continue;
      const method = m.toUpperCase();
      ops.set(`${method} ${normalizeRoute(p)}`, { method, path: p, op, shared: item.parameters ?? [] });
    }
  }
  return ops;
}

const BODY_TYPES = ['application/json', 'text/json', 'application/*+json'];

function inputOf(found, entry, resolver, errors, where) {
  const { op, shared } = found;
  const rename = entry.rename_params ?? {};
  const hide = new Set([...(entry.hide_params ?? [])].map((h) => h.toLowerCase()));
  const properties = {};
  const required = [];
  const params = [];
  const known = new Set();
  for (const prm of [...shared, ...(op.parameters ?? [])]) {
    if (prm.in === 'header' || prm.in === 'cookie') continue;
    known.add(prm.name);
    if (ALWAYS_HIDDEN.has(prm.name.toLowerCase()) || hide.has(prm.name.toLowerCase())) {
      if (prm.in === 'path') errors.push(`${where}: path parameter "${prm.name}" cannot be hidden`);
      continue;
    }
    const name = rename[prm.name] ?? prm.name;
    const schema = resolver.convert(prm.schema ?? {});
    if (prm.description && !schema.description) schema.description = prm.description;
    properties[name] = schema;
    if (prm.required || prm.in === 'path') required.push(name);
    params.push({ name, in: prm.in, api_name: prm.name });
  }
  let body = null;
  const content = op.requestBody?.content ?? {};
  const types = Object.keys(content);
  if (types.length) {
    if (types.some((t) => t.startsWith('multipart/') || t === 'application/x-www-form-urlencoded')) {
      errors.push(`${where}: takes a file or form upload (${types.join(', ')}); files go through upload sessions (decision 7), so this route must be out`);
      return null;
    }
    const type = BODY_TYPES.find((t) => content[t]) ?? types[0];
    const schema = resolver.convert(content[type].schema ?? {});
    const bodyRequired = !!op.requestBody.required;
    const props = schema.type === 'object' || schema.properties ? schema.properties : null;
    const clash = props && Object.keys(props).some((k) => k in properties);
    if (props && Object.keys(props).length && !clash && !schema.additionalProperties) {
      const fields = [];
      for (const [k, v] of Object.entries(props)) {
        known.add(k);
        if (hide.has(k.toLowerCase()) || ALWAYS_HIDDEN.has(k.toLowerCase())) continue;
        properties[k] = v;
        fields.push(k);
      }
      for (const r of schema.required ?? []) if (fields.includes(r)) required.push(r);
      body = { content_type: type, mode: 'fields', fields };
    } else {
      properties.body = { ...schema, description: schema.description ?? 'The request body (JSON).' };
      known.add('body');
      if (bodyRequired) required.push('body');
      body = { content_type: type, mode: 'whole', name: 'body' };
    }
  }
  for (const k of [...Object.keys(rename), ...(entry.hide_params ?? [])]) {
    if (!known.has(k)) errors.push(`${where}: rename_params/hide_params name "${k}" is not a parameter of the route`);
  }
  const inputSchema = { type: 'object', properties };
  if (required.length) inputSchema.required = [...new Set(required)];
  inputSchema.additionalProperties = false;
  return { inputSchema, params, body };
}

// { public: true } when the route belongs in the public REST API: a customer area, unless the entry says `public: false`.
// A public route needs a title, which names it in the Playground.
function publicOf(e, toolset, where, title, errors) {
  if (e.public !== undefined && typeof e.public !== 'boolean') errors.push(`${where}: "public" must be true or false`);
  if (e.public === true && !PUBLIC_TOOLSETS.has(toolset)) errors.push(`${where}: only the customer areas (${[...PUBLIC_TOOLSETS].join(', ')}) can be public`);
  if (!PUBLIC_TOOLSETS.has(toolset) || e.public === false) return {};
  if (!title) errors.push(`${where}: a public route needs a "title" (it names the call in the API Playground), or set public: false`);
  return { public: true };
}

function annotationsOf(title, safety, method, openWorld) {
  const a = { title, readOnlyHint: safety === 'read' };
  a.destructiveHint = ['draft_or_live', 'live_if', 'live', 'destructive'].includes(safety);
  a.idempotentHint = safety === 'read' || (safety !== 'destructive' && (method === 'PUT' || method === 'DELETE'));
  a.openWorldHint = !!openWorld;
  return a;
}

function textOf(entry) {
  return [entry.title, entry.description, entry.confirm_summary].filter(Boolean).join('\n');
}

function denyHits(text) {
  const lower = text.toLowerCase();
  return DENY_WORDS.filter((w) => new RegExp(`(^|[^a-z])${w}([^a-z]|$)`).test(lower));
}

/**
 * Runs every check and builds the outputs.
 * returns { errors: string[], warnings: string[], tools, routes, stats }
 */
export function run(root = findRoot()) {
  ROOT = root;
  const p = paths(root);
  const errors = [];
  const warnings = [];
  const openapi = JSON.parse(fs.readFileSync(p.openapi, 'utf8'));
  const ops = openapiIndex(openapi);
  const resolver = makeResolver(openapi);
  const scanned = scanControllers(p.controllers);
  const sourceRoutes = new Map(scanned.map((s) => [s.key, s]));
  const ab = JSON.parse(fs.readFileSync(p.agentBuilder, 'utf8'));
  const abTools = new Map(ab.tools.map((t) => [t.name, t]));
  const files = loadManifest(p, errors);

  // 1. Every route has exactly one entry, every entry names a route that exists.
  const byKey = new Map();
  for (const f of files) {
    for (const [i, e] of f.entries.entries()) {
      const where = `${rel(f.file)} #${i + 1} (${e?.route ?? 'no route'})`;
      if (!e || typeof e !== 'object') {
        errors.push(`${where}: not a mapping`);
        continue;
      }
      for (const k of Object.keys(e)) if (!ENTRY_KEYS.has(k)) errors.push(`${where}: unknown key "${k}"`);
      const r = parseRouteKey(e.route ?? '');
      if (!r) {
        errors.push(`${where}: "route" must be "METHOD /path", for example "GET /api/repositories/{id}"`);
        continue;
      }
      if (byKey.has(r.key)) errors.push(`${where}: route is also listed in ${byKey.get(r.key).where}`);
      byKey.set(r.key, { file: f, entry: e, where, route: r });
      if (!ops.has(r.key) && !sourceRoutes.has(r.key)) errors.push(`${where}: no such route in the API (removed or renamed?). Remove the entry or fix the route`);
    }
  }
  const missing = [];
  for (const key of new Set([...ops.keys(), ...sourceRoutes.keys()])) {
    if (!byKey.has(key)) missing.push(key);
  }
  for (const key of missing.sort()) {
    const s = sourceRoutes.get(key);
    const spelled = ops.get(key)?.path ?? s?.route ?? key;
    errors.push(`${key.split(' ')[0]} ${spelled}${s ? ` (${s.controller})` : ''}: new API route without an MCP decision. Add it to the toolset file it belongs to (include: true with tool and safety, or include: false with a reason); see contracts/mcp/README.md`);
  }

  // 2. Per entry rules, and build the tools of ready toolsets.
  const tools = [];
  const routes = [];
  const toolNames = new Map();
  const abUsed = new Set();
  const stats = { routes: byKey.size, in: 0, out: 0, by_toolset: {} };
  for (const { file, entry: e, where, route } of byKey.values()) {
    const ts = file.toolset;
    const ready = file.meta.status === 'ready';
    stats.by_toolset[ts ?? 'excluded'] ??= { in: 0, out: 0 };
    if (e.include === false) {
      stats.out++;
      stats.by_toolset[ts ?? 'excluded'].out++;
      if (!e.reason || !String(e.reason).trim()) errors.push(`${where}: include: false needs a "reason"`);
      continue;
    }
    if (e.include !== true) {
      errors.push(`${where}: "include" must be true or false`);
      continue;
    }
    stats.in++;
    stats.by_toolset[ts].in++;
    const src = sourceRoutes.get(route.key);
    if (src && (src.auth === 'anonymous' || src.auth === 'PlatformStaff')) {
      errors.push(`${where}: the route is ${src.auth === 'anonymous' ? 'anonymous ([AllowAnonymous])' : 'for EZOFIS staff only (PlatformStaff)'}; it can never be in the MCP manifest`);
    }
    const norm = normalizeRoute(route.route);
    if (BLOCKED.some((b) => b.test(norm)) || BLOCKED_KEYS.has(`${route.method} ${norm}`)) errors.push(`${where}: the API blocks this route for every key (design 4.2); it must be out`);
    const found = ops.get(route.key);
    if (!found) {
      errors.push(`${where}: the route is not in the API description (OpenAPI), so no tool can be generated; it must be out until the API describes it`);
      continue;
    }

    if (e.source === 'agent-builder') {
      const names = e.tools ?? [];
      if (!Array.isArray(names) || !names.length) errors.push(`${where}: source agent-builder needs "tools" (the Agent Builder contract tools that call this route)`);
      if (e.tool) errors.push(`${where}: use "tools" (a list), not "tool", with source agent-builder`);
      if (ts !== 'agents') errors.push(`${where}: source agent-builder is only for the agents toolset`);
      let worst = -1;
      for (const n of names) {
        const t = abTools.get(n);
        if (!t) {
          errors.push(`${where}: "${n}" is not a tool of contracts/agent-builder/mcp-tools.json`);
          continue;
        }
        abUsed.add(n);
        worst = Math.max(worst, SAFETY.indexOf(t._meta['ezofis/agent-builder'].safety));
      }
      if (e.safety) errors.push(`${where}: the safety of Agent Builder tools comes from mcp-tools.json; leave "safety" out`);
      if (e.poll !== undefined && !(typeof e.poll === 'string' && NAME.test(e.poll))) errors.push(`${where}: "poll" is the job kind this status route reports on (for example evaluation)`);
      // The first tool's title names the route in the public API reference; several tools share some routes.
      const first = abTools.get([...names].sort()[0]);
      const named = e.title ? { title: e.title, description: String(e.description ?? '').trim() }
        : names.length === 1 && first ? { title: first.title, description: String(first.description ?? '').trim() } : {};
      const pub = publicOf(e, ts, where, named.title, errors);
      if (ready && worst >= 0) routes.push({ method: route.method, route: found.path, safety: SAFETY[worst], toolset: ts, tools: [...names].sort(), ...(e.poll ? { poll: true } : {}), ...named, ...pub });
      continue;
    }
    // Hand-built tools (services/mcp/src/guided/): the route is allowed to keys, the tool itself is not generated.
    if (e.source === 'guided') {
      const names = e.tools ?? [];
      if (!Array.isArray(names) || !names.length || !names.every((n) => typeof n === 'string' && NAME.test(n) && n.length <= 64)) errors.push(`${where}: source guided needs "tools" (the hand-built tools that call this route)`);
      if (e.tool) errors.push(`${where}: use "tools" (a list), not "tool", with source guided`);
      if (!SAFETY.includes(e.safety)) errors.push(`${where}: "safety" must be one of ${SAFETY.join(', ')}`);
      for (const n of Array.isArray(names) ? names : []) {
        if (toolNames.has(n)) errors.push(`${where}: tool name "${n}" is also used by ${toolNames.get(n)}`);
        toolNames.set(n, where);
      }
      // An optional title and description name the route in the public API reference.
      const named = e.title ? { title: e.title, description: String(e.description ?? '').trim() } : {};
      const pub = publicOf(e, ts, where, named.title, errors);
      if (ready && SAFETY.includes(e.safety) && Array.isArray(names)) routes.push({ method: found.method, route: found.path, safety: e.safety, toolset: ts, tools: [...names].sort(), ...named, ...pub });
      continue;
    }
    if (e.source !== undefined) errors.push(`${where}: unknown source "${e.source}" (agent-builder or guided)`);
    if (!e.tool) {
      errors.push(`${where}: include: true needs a "tool" name`);
      continue;
    }
    if (!NAME.test(e.tool) || e.tool.length > 64) errors.push(`${where}: tool name "${e.tool}" must match ${NAME} and be at most 64 characters`);
    if (toolNames.has(e.tool)) errors.push(`${where}: tool name "${e.tool}" is also used by ${toolNames.get(e.tool)}`);
    if (abTools.has(e.tool)) errors.push(`${where}: tool name "${e.tool}" is an Agent Builder contract tool; use source: agent-builder`);
    toolNames.set(e.tool, where);
    if (!SAFETY.includes(e.safety)) {
      errors.push(`${where}: "safety" must be one of ${SAFETY.join(', ')}`);
      continue;
    }
    const hits = denyHits(textOf(e));
    if (hits.length) errors.push(`${where}: text shown to users has internal words: ${hits.join(', ')}`);
    if (e.poll !== undefined && !(typeof e.poll === 'string' && NAME.test(e.poll))) errors.push(`${where}: "poll" is the job kind this status route reports on (for example bulk_upload)`);
    if (e.idempotency !== undefined && !['required', 'optional', 'none'].includes(e.idempotency)) errors.push(`${where}: idempotency must be required, optional or none`);
    if (e.untrusted_paths !== undefined && !(Array.isArray(e.untrusted_paths) && e.untrusted_paths.length && e.untrusted_paths.every((u) => typeof u === 'string' && u && UNTRUSTED_PATH.test(u)))) {
      errors.push(`${where}: "untrusted_paths" is a list of response paths such as items[].comment`);
    }
    if (e.live_check !== undefined) {
      const lc = e.live_check;
      if (e.safety !== 'live_if') errors.push(`${where}: "live_check" only applies to live_if tools`);
      if (!lc || typeof lc.route !== 'string' || !LIVE_CHECK_ROUTE.test(lc.route.trim()) || typeof lc.field !== 'string' || !lc.field || !Array.isArray(lc.live_values) || !lc.live_values.length) {
        errors.push(`${where}: "live_check" needs route ("GET /api/..."), field and live_values`);
      }
    }
    for (const f of e.confirm_facts ?? []) {
      const r = typeof f === 'string' ? f : f?.route;
      if (typeof r !== 'string' || !FACT_ROUTE.test(r.trim()) || (typeof f !== 'string' && !NAME.test(f.as ?? ''))) {
        errors.push(`${where}: confirm_facts entries are "GET /api/...", a read-only "POST /api/...", "DELETE /api/...?dry_run=true", or {as, route}`);
      }
    }
    if (e.safety === 'read' && e.confirm_summary) warnings.push(`${where}: read tools never confirm; confirm_summary is ignored`);
    const built = inputOf(found, e, resolver, errors, where);
    if (!ready) continue;

    if (!e.title) errors.push(`${where}: "title" is required in a ready toolset`);
    if (!e.description) errors.push(`${where}: "description" is required in a ready toolset`);
    if (CONFIRM_REQUIRED.has(e.safety) && !e.confirm_summary) errors.push(`${where}: ${e.safety} tools need a "confirm_summary" (what the person is asked to agree to)`);
    if (!built) continue;
    if (JSON.stringify(built.inputSchema).includes('"format":"byte"')) errors.push(`${where}: an input carries file bytes (format: byte); files go through upload sessions (decision 7). Hide it with hide_params`);
    for (const name of Object.keys(built.inputSchema.properties)) {
      if (!INPUT_NAME.test(name)) errors.push(`${where}: input "${name}" is not a valid input name; hide it with hide_params`);
    }
    // Secrets are write-only inputs (design 6.9): marked for the client, never named in a confirmation.
    for (const name of e.secret_params ?? []) {
      const prop = built.inputSchema.properties[name];
      if (!prop) {
        errors.push(`${where}: secret_params name "${name}" is not an input of the tool`);
        continue;
      }
      built.inputSchema.properties[name] = { ...prop, writeOnly: true, 'x-ezofis-secret': true };
      if (String(e.confirm_summary ?? '').includes(`{${name}`)) errors.push(`${where}: confirm_summary must not show the secret input "${name}"`);
    }
    // {input}, or {fact.path} for a fact of confirm_facts (filled by the MCP server from its own reads, design 5.4).
    const facts = new Set((e.confirm_facts ?? []).map(factName));
    for (const m of String(e.confirm_summary ?? '').matchAll(/\{([^}]+)\}/g)) {
      const name = m[1].split('|')[0]; // `{x|none}`: what to say when x is absent
      const head = name.split('.')[0];
      // Dotted inputs (`{body.review}`) are inputs too (S8b).
      const ok = name.includes('.') ? facts.has(head) || (head === 'facts' && facts.has(name.split('.')[1])) || head in built.inputSchema.properties : head in built.inputSchema.properties;
      if (!ok) errors.push(`${where}: confirm_summary placeholder {${m[1]}} is not an input of the tool or a fact (inputs: ${Object.keys(built.inputSchema.properties).join(', ') || 'none'}; facts: ${[...facts].join(', ') || 'none'})`);
    }
    // The ETag a read answered, sent as If-Match (design 10.4).
    if (e.etag_input) built.inputSchema.properties.etag = { type: 'string', description: 'The etag you read. The change is refused when it is no longer current.' };
    const meta = {
      toolset: ts,
      safety: e.safety,
      confirm: CONFIRM_RULE[e.safety],
      source: 'openapi',
      method: found.method,
      route: found.path,
      params: built.params,
      body: built.body,
      uses_model_tokens: e.uses_model_tokens ?? e.safety === 'test',
      idempotency: e.idempotency ?? 'none',
    };
    if (file.meta.admin_only) meta.admin_only = true;
    if (e.confirm_summary) meta.confirm_summary = e.confirm_summary;
    if (e.confirm_facts) meta.confirm_facts = e.confirm_facts;
    if (e.lookup) meta.lookup = e.lookup;
    if (e.poll) meta.poll = e.poll;
    if (e.tags) meta.tags = e.tags;
    if (e.untrusted_paths) meta.untrusted_paths = e.untrusted_paths;
    if (e.live_check) meta.live_check = e.live_check;
    if (e.recoverable) meta.recoverable = true;
    if (e.refuse_when) meta.refuse_when = e.refuse_when;
    tools.push({
      name: e.tool,
      title: e.title,
      description: String(e.description).trim(),
      inputSchema: built.inputSchema,
      annotations: annotationsOf(e.title, e.safety, found.method, e.open_world),
      _meta: { 'ezofis/mcp': meta },
    });
    // title and description also name the route in the public API reference (API Playground).
    routes.push({ method: found.method, route: found.path, safety: e.safety, toolset: ts, tools: [e.tool], ...(e.poll ? { poll: true } : {}), ...(e.idempotency === 'required' ? { idempotency: 'required' } : {}), title: e.title, description: String(e.description).trim(), ...publicOf(e, ts, where, e.title, errors) });
  }

  // 3. The Agent Builder contract tools, merged unchanged (plus the common _meta) into the agents toolset. Aliases (`alias_of`, e.g.
  //    evaluation_wait -> job_wait) are served by the MCP server itself and are not in the catalogue.
  const agents = files.find((f) => f.toolset === 'agents');
  if (agents?.meta.status === 'ready') {
    for (const t of ab.tools) {
      if (toolNames.has(t.name)) continue;
      const m = t._meta['ezofis/agent-builder'];
      if (m.alias_of) {
        if (abUsed.has(t.name)) errors.push(`agents: "${t.name}" is an alias of ${m.alias_of}; no manifest route may point at it`);
        continue;
      }
      if (!abUsed.has(t.name)) warnings.push(`agents: Agent Builder tool "${t.name}" calls no single manifest route (${m.method} ${m.route}); it is kept as the contract defines it`);
      errors.push(...checkAgentBuilderTool(t));
      const meta = { toolset: 'agents', safety: m.safety, confirm: m.confirm, source: 'agent-builder', method: m.method, route: m.route, uses_model_tokens: m.uses_model_tokens };
      for (const k of AB_PASS_THROUGH) if (m[k] !== undefined) meta[k] = m[k];
      tools.push({ ...t, _meta: { ...t._meta, 'ezofis/mcp': meta } });
    }
  }

  const order = (ts) => TOOLSETS.indexOf(ts);
  tools.sort((a, b) => order(a._meta['ezofis/mcp'].toolset) - order(b._meta['ezofis/mcp'].toolset) || a.name.localeCompare(b.name));
  routes.sort((a, b) => normalizeRoute(a.route).localeCompare(normalizeRoute(b.route)) || a.method.localeCompare(b.method));

  const toolsets = files
    .filter((f) => f.toolset)
    .sort((a, b) => order(a.toolset) - order(b.toolset))
    .map((f) => ({
      name: f.toolset,
      title: f.meta.title,
      summary: f.meta.summary,
      default: f.meta.default,
      status: f.meta.status,
      tools: tools.filter((t) => t._meta['ezofis/mcp'].toolset === f.toolset).length,
    }));

  const toolsJson = {
    $comment: 'GENERATED by tools/mcp-manifest from contracts/mcp/toolsets/*.yaml, contracts/agent-builder/mcp-tools.json and contracts/mcp/generated/openapi.json. Do not edit; run `npm run generate` in tools/mcp-manifest. Only toolsets with status "ready" have tools.',
    version: 1,
    toolsets,
    tools,
  };
  const routesJson = {
    $comment: 'GENERATED by tools/mcp-manifest. The routes MCP keys may call (design 4.2 step 5). Match: the endpoint\'s HTTP method and its route template normalized as in tools/mcp-manifest/src/routes.js (leading "/", lower case, constraints, defaults, "?" and catch-all "*" removed). `safety` decides read-only keys (only "read"); `toolset` decides the organization\'s toolset switch; `poll: true` marks job status routes (a tenth of a call for the rate limit). Do not edit; run `npm run generate` in tools/mcp-manifest.',
    version: 1,
    routes,
  };
  return { errors, warnings, tools: toolsJson, routes: routesJson, stats };
}

// Keys of `_meta["ezofis/agent-builder"]` that reach `_meta["ezofis/mcp"]` as they are (design 5.4, 10.2, 10.3).
const AB_PASS_THROUGH = ['confirm_summary', 'confirm_facts', 'if_match_fact', 'poll', 'idempotency', 'tags'];

/** Checks of one Agent Builder contract tool (slice S7): token confirm, summaries, facts, no file bytes. */
export function checkAgentBuilderTool(t) {
  const errors = [];
  const m = t._meta['ezofis/agent-builder'];
  const where = `contracts/agent-builder/mcp-tools.json: ${t.name}`;
  const props = t.inputSchema?.properties ?? {};
  if (!SAFETY.includes(m.safety)) errors.push(`${where}: unknown safety "${m.safety}"`);
  if (m.confirm !== 'never') {
    if (props.confirm?.type !== 'string') errors.push(`${where}: a confirming tool takes confirm as the token string (design 5.4)`);
    if (!m.confirm_summary) errors.push(`${where}: a confirming tool needs a confirm_summary`);
  } else if (props.confirm) {
    errors.push(`${where}: a tool that never confirms has no confirm input`);
  }
  if (/content_base64|"format":"(byte|binary)"/.test(JSON.stringify(t.inputSchema))) errors.push(`${where}: an input carries file bytes; files go through upload sessions (decision 7)`);
  const facts = [];
  for (const [i, f] of (m.confirm_facts ?? []).entries()) {
    const spec = typeof f === 'string' ? { route: f } : f;
    const route = parseRouteKey(spec?.route ?? '');
    if (!route || route.method !== 'GET' || !route.route.startsWith('/api/')) {
      errors.push(`${where}: confirm_facts[${i}] must be "GET /api/..." (a read call)`);
      continue;
    }
    for (const p of route.route.matchAll(/\{([^}]+)\}/g)) if (!(p[1] in props)) errors.push(`${where}: confirm_facts[${i}] route parameter {${p[1]}} is not an input`);
    if (typeof f === 'object') {
      if (!NAME.test(f.as ?? '')) errors.push(`${where}: confirm_facts[${i}].as must be a name`);
      if (f.fields !== undefined && !(Array.isArray(f.fields) && f.fields.every((x) => typeof x === 'string' && x))) errors.push(`${where}: confirm_facts[${i}].fields is a list of dotted paths`);
      facts.push(f.as);
    }
  }
  for (const ph of String(m.confirm_summary ?? '').matchAll(/\{([^}]+)\}/g)) {
    const root = ph[1].split('.')[0];
    if (!(root in props) && !facts.includes(root)) errors.push(`${where}: confirm_summary placeholder {${ph[1]}} is neither an input nor a fact (${facts.join(', ') || 'no facts'})`);
  }
  const hits = denyHits([t.title, t.description, m.confirm_summary].filter(Boolean).join('\n'));
  if (hits.length) errors.push(`${where}: text shown to users has internal words: ${hits.join(', ')}`);
  if (m.if_match_fact && !facts.includes(String(m.if_match_fact).split('.')[0])) errors.push(`${where}: if_match_fact must point into a confirm fact`);
  return errors;
}

export function serialize(obj) {
  return JSON.stringify(obj, null, 2) + '\n';
}
