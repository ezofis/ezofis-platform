import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { scanControllers } from '../src/controllers.js';
import { checkAgentBuilderTool, findRoot, run, TOOLSETS } from '../src/generate.js';
import { normalizeRoute } from '../src/routes.js';

test('normalizeRoute: one spelling for templates from OpenAPI, controllers and the manifest', () => {
  assert.equal(normalizeRoute('api/Workflows/{id:guid}'), '/api/workflows/{id}');
  assert.equal(normalizeRoute('/api/workflow/listByUserId/{wId?}'), '/api/workflow/listbyuserid/{wid}');
  assert.equal(normalizeRoute('/api/agent-builder/agents/{slug}/data/{**rest}'), '/api/agent-builder/agents/{slug}/data/{rest}');
  assert.equal(normalizeRoute('/api/x/{n:int=5}/'), '/api/x/{n}');
});

// A tiny repo: two controllers, an OpenAPI document and a manifest, changed per test.
function fixture({ manifest, extraController = '', openapiExtra = {} } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-manifest-'));
  const w = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), typeof text === 'string' ? text : JSON.stringify(text, null, 2));
  };
  w(
    'services/api/src/Api/Controllers/ThingsController.cs',
    `
[ApiController]
[Route("api/[controller]")]
[Authorize(Policy = AuthorizationPolicies.TenantUser)]
public sealed class ThingsController(IThingService things) : ControllerBase
{
    /// <summary>List.</summary>
    [HttpGet]
    public IActionResult List() => Ok();

    [HttpPost("{id:guid}/share")] // shares
    public IActionResult Share(Guid id, [FromBody] ShareRequest body) => Ok();

    [HttpPost("upload")]
    public IActionResult Upload([FromForm] IFormFile file) => Ok();

    [HttpGet("public/{token}")]
    [Microsoft.AspNetCore.Authorization.AllowAnonymous]
    public IActionResult Guest(string token) => Ok();
${extraController}
}
`,
  );
  const op = (extra = {}) => ({ responses: { 200: { description: 'OK' } }, ...extra });
  w('contracts/mcp/generated/openapi.json', {
    openapi: '3.0.1',
    paths: {
      '/api/Things': { get: op({ parameters: [{ name: 'X-Tenant-Id', in: 'header' }, { name: 'tenantId', in: 'query', schema: { type: 'string' } }] }) },
      '/api/Things/{id}/share': {
        post: op({
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
          requestBody: { content: { 'application/json': { schema: { $ref: '#/components/schemas/ShareRequest' } } } },
        }),
      },
      '/api/Things/upload': { post: op({ requestBody: { content: { 'multipart/form-data': { schema: { type: 'object' } } } } }) },
      '/api/Things/public/{token}': { get: op({ parameters: [{ name: 'token', in: 'path', required: true, schema: { type: 'string' } }] }) },
      ...openapiExtra,
    },
    components: {
      schemas: {
        ShareRequest: {
          type: 'object',
          required: ['email'],
          properties: { email: { type: 'string', nullable: true }, message: { type: 'string' }, id2: { type: 'string', readOnly: true } },
        },
      },
    },
  });
  w('contracts/agent-builder/mcp-tools.json', { version: '0.1.0', tools: [] });
  const base = {
    toolset: 'documents',
    title: 'Documents',
    default: false,
    status: 'ready',
    summary: 'Things.',
    routes: [
      { route: 'GET /api/Things', include: true, tool: 'things_list', safety: 'read', title: 'Things', description: 'All things.' },
      {
        route: 'POST /api/Things/{id}/share',
        include: true,
        tool: 'thing_share',
        safety: 'live',
        title: 'Share a thing',
        description: 'Share a thing by email.',
        confirm_summary: 'Share thing {id} with {email}.',
        open_world: true,
      },
      { route: 'POST /api/Things/upload', include: false, reason: 'Multipart; upload sessions' },
      { route: 'GET /api/Things/public/{token}', include: false, reason: 'Anonymous guest page' },
    ],
  };
  const docs = manifest ? manifest(structuredClone(base)) : base;
  const yaml = (o) => JSON.stringify(o, null, 2); // JSON is valid YAML
  for (const t of TOOLSETS) {
    const body = t === 'documents' ? docs : { toolset: t, title: t, default: false, status: 'seeded', summary: t, routes: [] };
    w(`contracts/mcp/toolsets/${t}.yaml`, yaml(body));
  }
  w('contracts/mcp/excluded.yaml', yaml({ description: 'x', routes: [] }));
  return root;
}

const errorsOf = (root) => run(root).errors;
const has = (errors, text) => assert.ok(errors.some((e) => e.includes(text)), `expected an error with "${text}", got:\n${errors.join('\n')}`);

test('a complete manifest passes and builds tools.json and routes.json', () => {
  const result = run(fixture());
  assert.deepEqual(result.errors, []);
  const tools = Object.fromEntries(result.tools.tools.map((t) => [t.name, t]));
  assert.deepEqual(Object.keys(tools).sort(), ['thing_share', 'things_list']);
  // header and tenant parameters never reach the model
  assert.deepEqual(tools.things_list.inputSchema.properties, {});
  // body fields are flattened, read-only ones dropped, nullable becomes a "null" type
  const share = tools.thing_share;
  assert.deepEqual(Object.keys(share.inputSchema.properties).sort(), ['email', 'id', 'message']);
  assert.deepEqual(share.inputSchema.properties.email.type, ['string', 'null']);
  assert.deepEqual(share.inputSchema.required.sort(), ['email', 'id']);
  assert.equal(share.annotations.destructiveHint, true);
  assert.equal(share.annotations.openWorldHint, true);
  assert.equal(share._meta['ezofis/mcp'].confirm, 'always');
  assert.equal(tools.things_list.annotations.readOnlyHint, true);
  assert.deepEqual(
    result.routes.routes.map((r) => `${r.method} ${r.route} ${r.safety}`),
    ['GET /api/Things read', 'POST /api/Things/{id}/share live'],
  );
});

test('a new API route without a decision fails', () => {
  const root = fixture({
    extraController: '    [HttpDelete("{id:guid}")]\n    public IActionResult Delete(Guid id) => Ok();',
    openapiExtra: { '/api/Things/{id}': { delete: { responses: {} } } },
  });
  has(errorsOf(root), 'DELETE /api/Things/{id} (ThingsController): new API route without an MCP decision');
});

test('a route hidden from OpenAPI is still found in the controllers', () => {
  const root = fixture({ extraController: '    [HttpGet("hidden")]\n    [ApiExplorerSettings(IgnoreApi = true)]\n    public IActionResult Hidden() => Ok();' });
  has(errorsOf(root), 'GET /api/Things/hidden (ThingsController): new API route without an MCP decision');
});

test('an entry for a route that no longer exists fails', () => {
  const root = fixture({ manifest: (m) => (m.routes.push({ route: 'GET /api/Gone', include: false, reason: 'x' }), m) });
  has(errorsOf(root), 'no such route in the API');
});

test('out needs a reason, in needs a valid tool and safety', () => {
  has(errorsOf(fixture({ manifest: (m) => (delete m.routes[2].reason, m) })), 'include: false needs a "reason"');
  has(errorsOf(fixture({ manifest: (m) => ((m.routes[0].tool = 'Things-List'), m) })), 'must match');
  has(errorsOf(fixture({ manifest: (m) => ((m.routes[0].safety = 'safe'), m) })), '"safety" must be one of');
  has(errorsOf(fixture({ manifest: (m) => ((m.routes[1].tool = 'things_list'), m) })), 'is also used by');
});

test('anonymous and multipart routes can never be in', () => {
  const anon = fixture({ manifest: (m) => ((m.routes[3] = { route: 'GET /api/Things/public/{token}', include: true, tool: 'guest', safety: 'read', title: 't', description: 'd' }), m) });
  has(errorsOf(anon), 'anonymous ([AllowAnonymous])');
  const multi = fixture({ manifest: (m) => ((m.routes[2] = { route: 'POST /api/Things/upload', include: true, tool: 'thing_upload', safety: 'live', title: 't', description: 'd', confirm_summary: 'c' }), m) });
  has(errorsOf(multi), 'upload sessions');
});

test('ready toolsets need plain text and a confirmation summary for live tools', () => {
  has(errorsOf(fixture({ manifest: (m) => (delete m.routes[1].confirm_summary, m) })), 'need a "confirm_summary"');
  has(errorsOf(fixture({ manifest: (m) => (delete m.routes[0].description, m) })), '"description" is required');
  has(errorsOf(fixture({ manifest: (m) => ((m.routes[0].description = 'Reads the blob'), m) })), 'internal words: blob');
  has(errorsOf(fixture({ manifest: (m) => ((m.routes[1].confirm_summary = 'Share {thing}'), m) })), 'placeholder {thing}');
});

test('confirmation facts: placeholders may name a fact, routes are reads or dry runs (S8a)', () => {
  const withFacts = (facts, summary) => (m) => ((m.routes[1].confirm_facts = facts), (m.routes[1].confirm_summary = summary), m);
  const ok = run(fixture({ manifest: withFacts([{ as: 'thing', route: 'GET /api/Things/{id}' }], 'Share {thing.name} with {email}.') }));
  assert.deepEqual(ok.errors, []);
  const share = ok.tools.tools.find((t) => t.name === 'thing_share');
  assert.deepEqual(share._meta['ezofis/mcp'].confirm_facts, [{ as: 'thing', route: 'GET /api/Things/{id}' }]);
  // A plain route is named like services/mcp names it: the last fixed segment, singular.
  assert.deepEqual(run(fixture({ manifest: withFacts(['GET /api/Things/{id}/owners'], 'Share with {owner.name}.') })).errors, []);
  assert.deepEqual(run(fixture({ manifest: withFacts([{ as: 'purge', route: 'DELETE /api/Things/{id}?dry_run=true' }], 'Delete {purge.count}.') })).errors, []);
  has(errorsOf(fixture({ manifest: withFacts([{ as: 'thing', route: 'GET /api/Things/{id}' }], 'Share {other.name}.') })), 'placeholder {other.name}');
  has(errorsOf(fixture({ manifest: withFacts([{ as: 'x', route: 'DELETE /api/Things/{id}' }], 'Share.') })), 'confirm_facts entries');
  has(errorsOf(fixture({ manifest: withFacts([{ as: 'x', route: 'PUT /api/Things/{id}' }], 'Share.') })), 'confirm_facts entries');
});

test('untrusted_paths and live_check go into _meta and are checked (S8a)', () => {
  const ok = run(
    fixture({
      manifest: (m) => (
        (m.routes[0].untrusted_paths = ['[].name', 'items[].comments[].body']),
        (m.routes[1].safety = 'live_if'),
        (m.routes[1].live_check = { route: 'GET /api/Things/{id}', field: 'startsWorkflow', live_values: [true, null] }),
        m
      ),
    }),
  );
  assert.deepEqual(ok.errors, []);
  const tools = Object.fromEntries(ok.tools.tools.map((t) => [t.name, t._meta['ezofis/mcp']]));
  assert.deepEqual(tools.things_list.untrusted_paths, ['[].name', 'items[].comments[].body']);
  assert.deepEqual(tools.thing_share.live_check, { route: 'GET /api/Things/{id}', field: 'startsWorkflow', live_values: [true, null] });
  assert.equal(tools.thing_share.confirm, 'when_target_is_live');
  has(errorsOf(fixture({ manifest: (m) => ((m.routes[0].untrusted_paths = ['items..body']), m) })), '"untrusted_paths"');
  has(errorsOf(fixture({ manifest: (m) => ((m.routes[1].live_check = { route: 'GET /api/Things/{id}', field: 'x', live_values: [true] }), m) })), 'only applies to live_if');
  has(
    errorsOf(fixture({ manifest: (m) => ((m.routes[1].safety = 'live_if'), (m.routes[1].live_check = { route: 'POST /api/Things', field: 'x', live_values: [true] }), m) })),
    '"live_check" needs',
  );
});

test('seeded toolsets need decisions only, and produce no tools yet', () => {
  const result = run(fixture({ manifest: (m) => ((m.status = 'seeded'), delete m.routes[1].confirm_summary, delete m.routes[0].title, m) }));
  assert.deepEqual(result.errors, []);
  assert.equal(result.tools.tools.length, 0);
  assert.equal(result.routes.routes.length, 0);
});

test('the controller scanner reads routes, aliases and authorization', () => {
  const root = fixture({ extraController: '    [HttpPut("{id:guid}")]\n    [Authorize(Policy = AuthorizationPolicies.PlatformStaff)]\n    public async Task<IActionResult> Put(Guid id) => Ok();' });
  const routes = scanControllers(path.join(root, 'services/api/src/Api/Controllers'));
  const by = Object.fromEntries(routes.map((r) => [r.key, r.auth]));
  assert.equal(by['GET /api/things'], 'TenantUser');
  assert.equal(by['POST /api/things/{id}/share'], 'TenantUser');
  assert.equal(by['GET /api/things/public/{token}'], 'anonymous');
  assert.equal(by['PUT /api/things/{id}'], 'PlatformStaff');
});

test('the real manifest passes and its generated files are up to date', () => {
  const root = findRoot(import.meta.dirname);
  const result = run(root);
  assert.deepEqual(result.errors, []);
  const read = (f) => fs.readFileSync(path.join(root, 'contracts/mcp/generated', f), 'utf8');
  assert.equal(read('tools.json'), JSON.stringify(result.tools, null, 2) + '\n');
  assert.equal(read('routes.json'), JSON.stringify(result.routes, null, 2) + '\n');
  // never a staff or anonymous route, never a blocked prefix
  for (const r of result.routes.routes) assert.doesNotMatch(r.route.toLowerCase(), /^\/api\/(auth|admin|signup)\//);
});

test('the routes the data table tools read for their confirmations are part of MCP', () => {
  // The server refuses to read a route that is not in routes.json (not_in_mcp), which would break the confirmation.
  const result = run(findRoot(import.meta.dirname));
  const included = new Set(result.routes.routes.filter((r) => r.method === 'GET').map((r) => r.route.toLowerCase()));
  let checked = 0;
  for (const tool of result.tools.tools) {
    if (!tool.name.startsWith('data_table')) continue;
    for (const fact of tool._meta['ezofis/mcp'].confirm_facts ?? []) {
      const route = (typeof fact === 'string' ? fact : fact.route).replace(/^GET /, '').split('?')[0].toLowerCase();
      assert.ok(included.has(route), `${tool.name}: ${route} is read for the confirmation but is not an included route`);
      checked += 1;
    }
  }
  assert.ok(checked >= 4);
});

test('idempotency: required reaches routes.json, so the API can replay a retried write (N-04)', () => {
  const result = run(fixture({ manifest: (m) => { m.routes[1].idempotency = 'required'; return m; } }));
  assert.deepEqual(result.errors, []);
  const share = result.routes.routes.find((r) => r.route === '/api/Things/{id}/share');
  assert.equal(share.idempotency, 'required');
  assert.equal(result.routes.routes.find((r) => r.route === '/api/Things').idempotency, undefined);
});

test('public: a new route of a customer area is public by default; public: false keeps it private', () => {
  const result = run(fixture({ manifest: (m) => { m.routes[1].public = false; return m; } }));
  assert.deepEqual(result.errors, []);
  const byRoute = Object.fromEntries(result.routes.routes.map((r) => [r.route, r]));
  // No public key at all: it shows up in the API Playground on its own.
  assert.equal(byRoute['/api/Things'].public, true);
  assert.equal(byRoute['/api/Things/{id}/share'].public, undefined);
});

test('public must be true or false', () => {
  has(errorsOf(fixture({ manifest: (m) => { m.routes[0].public = 'yes'; return m; } })), '"public" must be true or false');
});

test('confirm_summary may use read facts and dotted inputs, but not unknown names', () => {
  const ok = run(fixture({
    manifest: (m) => {
      m.routes[1].confirm_facts = ['GET /api/Things/{id}/next', { as: 'other', route: 'GET /api/Things?ids={id}' }];
      m.routes[1].confirm_summary = 'Share {next.request.number} and {other.text} with {email.address}.';
      return m;
    },
  }));
  assert.deepEqual(ok.errors, []);
  const bad = run(fixture({ manifest: (m) => { m.routes[1].confirm_summary = 'Share {nope.x}.'; return m; } }));
  has(bad.errors, 'placeholder {nope.x}');
});

// Slice S7: the Agent Builder contract tools (contracts/agent-builder/mcp-tools.json) are checked like generated ones.
function abTool(meta = {}, props = {}) {
  return {
    name: 'agent_thing_set',
    title: 'Set a thing',
    description: 'Sets a thing.',
    inputSchema: { type: 'object', properties: { slug: { type: 'string' }, confirm: { type: 'string' }, ...props } },
    _meta: {
      'ezofis/agent-builder': {
        method: 'PUT', route: '/api/agent-builder/agents/{slug}/thing', safety: 'live', confirm: 'always',
        confirm_summary: 'Set the thing of {agent.name} ({slug}).',
        confirm_facts: [{ as: 'agent', route: 'GET /api/agent-builder/agents/{slug}', fields: ['name'] }],
        ...meta,
      },
    },
  };
}

test('Agent Builder tools: token confirm, a summary from inputs and facts, read-only facts, no file bytes', () => {
  assert.deepEqual(checkAgentBuilderTool(abTool()), []);
  const bool = abTool({}, { confirm: { type: 'boolean' } });
  assert.match(checkAgentBuilderTool(bool).join('\n'), /token string/);
  assert.match(checkAgentBuilderTool(abTool({ confirm_summary: undefined })).join('\n'), /needs a confirm_summary/);
  assert.match(checkAgentBuilderTool(abTool({ confirm_summary: 'Set {nothing.here}.' })).join('\n'), /neither an input nor a fact/);
  assert.match(checkAgentBuilderTool(abTool({ confirm_facts: [{ as: 'agent', route: 'POST /api/agent-builder/agents/{slug}' }] })).join('\n'), /read call/);
  assert.match(checkAgentBuilderTool(abTool({ confirm_facts: [{ as: 'agent', route: 'GET /api/agent-builder/agents/{other}' }] })).join('\n'), /\{other\} is not an input/);
  assert.match(checkAgentBuilderTool(abTool({}, { file: { type: 'string', format: 'byte' } })).join('\n'), /file bytes/);
  assert.match(checkAgentBuilderTool(abTool({ if_match_fact: 'readiness.etag' })).join('\n'), /if_match_fact/);
  const never = abTool({ safety: 'read', confirm: 'never', confirm_summary: undefined, confirm_facts: undefined });
  assert.match(checkAgentBuilderTool(never).join('\n'), /never confirms has no confirm input/);
  assert.match(checkAgentBuilderTool({ ...abTool(), description: 'Staff only.' }).join('\n'), /internal words: staff/);
});

test('the real Agent Builder contract: tokens, summaries, upload sessions, and job_wait instead of evaluation_wait', () => {
  const root = findRoot();
  const out = run(root);
  const ab = out.tools.tools.filter((t) => t._meta['ezofis/mcp'].source === 'agent-builder');
  const names = ab.map((t) => t.name);
  assert.ok(!names.includes('evaluation_wait'), 'evaluation_wait is the MCP server alias of job_wait');
  assert.ok(!names.includes('agent_test_file_upload'), 'files come through upload sessions');
  assert.ok(names.includes('agent_definition_put') && names.includes('agent_get'));
  const get = ab.find((t) => t.name === 'agent_get');
  assert.equal(get._meta['ezofis/mcp'].route, '/api/agent-builder/agents/{slug}');
  const publish = ab.find((t) => t.name === 'agent_publish')._meta['ezofis/mcp'];
  assert.equal(publish.if_match_fact, 'readiness.etag');
  assert.ok(publish.confirm_facts.some((f) => f.as === 'readiness'));
  assert.equal(ab.find((t) => t.name === 'evaluation_start')._meta['ezofis/mcp'].poll, 'evaluation');
  for (const t of ab) {
    if (t._meta['ezofis/mcp'].confirm === 'never') continue;
    assert.equal(t.inputSchema.properties.confirm.type, 'string', t.name);
    assert.ok(t._meta['ezofis/mcp'].confirm_summary, t.name);
  }
  assert.ok(!JSON.stringify(out.tools).includes('content_base64'));
});
