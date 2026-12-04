import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Catalog } from '../src/catalog.js';
import { withGuidedTools } from '../src/guided/index.js';
import { WORKFLOW_TOOLS } from '../src/guided/workflow.js';
import { connect, startHarness, structured, type Harness } from './helpers.js';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const routes = (
  JSON.parse(readFileSync(`${root}contracts/mcp/generated/routes.json`, 'utf8')) as {
    routes: { method: string; route: string; safety: string; toolset: string; tools: string[] }[];
  }
).routes;
const norm = (r: string) => r.toLowerCase().replace(/\{([^}:]+):[^}]+\}/g, '{$1}');
const baked = Catalog.fromFile(`${root}services/mcp/generated/tools.json`);

describe('workflow design tools', () => {
  it('match the manifest entries (method, route, class)', () => {
    const allowed = routes.filter((r) => r.toolset === 'workflow_design');
    for (const t of WORKFLOW_TOOLS) {
      const m = t._meta['ezofis/mcp'];
      const entry = allowed.find((r) => r.method === m.method && norm(r.route) === norm(m.route));
      expect(entry, `${t.name}: ${m.method} ${m.route}`).toBeDefined();
      expect(entry!.tools).toContain(t.name);
      expect(entry!.safety).toBe(m.safety);
    }
  });

  it('are added to the catalogue next to publish, which asks first and sends the etag', () => {
    const catalog = withGuidedTools(baked);
    const names = catalog.toolsIn('workflow_design').map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining([...WORKFLOW_TOOLS.map((t) => t.name), 'workflow_publish', 'workflow_update']));
    const publish = catalog.byName.get('workflow_publish')!;
    expect(publish._meta['ezofis/mcp'].confirm).toBe('always');
    expect(Object.keys(publish.inputSchema.properties ?? {})).toEqual(expect.arrayContaining(['etag', 'confirm']));
  });

  it('ask before every change to a published workflow and need the etag', () => {
    for (const t of WORKFLOW_TOOLS.filter((x) => x._meta['ezofis/mcp'].safety === 'live_if')) {
      expect(t._meta['ezofis/mcp'].confirm).toBe('if_live');
      expect(t._meta['ezofis/mcp'].live_check?.field).toBe('live');
      expect(t.inputSchema.required).toEqual(expect.arrayContaining(['workflow_id', 'etag']));
    }
  });
});

const ID = '0f8fad5b-d9cb-469f-a165-70867728950e';
const DESIGN = `/api/workflows/${ID}/design`;
const STEPS = `POST ${DESIGN}/steps`;
const add = { workflow_id: ID, etag: 'abc123', type: 'approval', name: 'Manager approval', after_step_id: 'start' };

describe('calling the workflow tools', () => {
  let h: Harness;
  beforeEach(async () => {
    h = await startHarness({ MCP_TOOLS_PATH: `${root}services/mcp/generated/tools.json` });
    h.api.on(STEPS, () => ({ body: { step: { step_id: 'manager_approval' }, etag: 'def456', issues: [] } }));
  });
  afterEach(async () => {
    await h.stop();
  });

  const design = (live: boolean) => h.api.on(`GET ${DESIGN}`, () => ({ body: { name: 'Purchases', live, open_requests: 4 } }));
  const client = async () => (await connect(h, { query: '?toolsets=workflow_design' })).client;

  it('changes a draft at once, sending the etag as If-Match', async () => {
    design(false);
    const r = await (await client()).callTool({ name: 'workflow_step_add', arguments: add });
    expect(structured(r)['etag']).toBe('def456');
    const [sent] = h.api.calls(STEPS);
    expect(sent!.headers['if-match']).toBe('abc123');
    expect(sent!.body).toEqual({ type: 'approval', name: 'Manager approval', after_step_id: 'start' });
  });

  it('asks the person before changing a published workflow, then sends it', async () => {
    design(true);
    const c = await client();
    const first = structured(await c.callTool({ name: 'workflow_step_add', arguments: add }));
    expect(first['needs_confirmation']).toBe(true);
    expect(first['summary']).toContain('Purchases is published (4 open requests)');
    expect(h.api.calls(STEPS)).toHaveLength(0);
    await c.callTool({ name: 'workflow_step_add', arguments: { ...add, confirm: first['confirm_token'] } });
    expect(h.api.calls(STEPS)).toHaveLength(1);
  });

  it('does not ask to publish a workflow that has errors', async () => {
    h.api.on(`POST ${DESIGN}/validate`, () => ({
      body: { name: 'Purchases', live: false, open_requests: 0, refusal: { status: 422, error: 'has_issues', message: 'No end.' } },
    }));
    const r = await (await client()).callTool({ name: 'workflow_publish', arguments: { id: ID } });
    expect(r.isError).toBe(true);
    expect(structured(r)['error']).toBe('has_issues');
    expect(h.api.calls(`POST /api/Workflows/${ID}/publish`)).toHaveLength(0);
  });
});
