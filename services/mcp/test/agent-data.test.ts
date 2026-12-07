import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { connect, sessionBody, startHarness, structured, type Harness } from './helpers.js';

const TOOLS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'generated', 'tools.json');
const BASE = '/api/agent-builder/agents/qualify';

describe('agent data tools send the fields of `body` as the request body', () => {
  let h: Harness;
  beforeEach(async () => {
    h = await startHarness({ MCP_TOOLS_PATH: TOOLS });
    h.api.session = sessionBody({ permissions: { is_admin: true, agent_builder_actions: ['read', 'write', 'edit'], categories: ['mcp'] } });
    h.api.on(`GET ${BASE}/draft/settings`, () => ({ body: { mode: 'draft' } }));
  });
  afterEach(async () => {
    await h.stop();
  });

  const call = async (name: string, args: Record<string, unknown>) => {
    const { client } = await connect(h);
    const answer = structured(await client.callTool({ name, arguments: args }));
    await client.close();
    return answer;
  };
  const sent = (route: string) => h.api.calls(route).map((c) => (typeof c.body === 'string' ? JSON.parse(c.body) : c.body));

  it('creates a table', async () => {
    const body = { name: 'limits', key_columns: ['category'], text: 'category\tlimit\ntravel\t5000' };
    h.api.on(`POST ${BASE}/data/tables`, () => ({ body: { outcome: 'draft' } }));
    expect((await call('agent_data_create', { slug: 'qualify', kind: 'table', body }))['outcome']).toBe('draft');
    expect(sent(`POST ${BASE}/data/tables`)).toEqual([body]);
  });

  it('saves a rule set, with the note beside the rows', async () => {
    h.api.on(`PUT ${BASE}/data/rules/blocked`, () => ({ body: { outcome: 'draft' } }));
    await call('agent_data_save', { slug: 'qualify', kind: 'rules', name: 'blocked', body: { rows: [] }, note: 'Cleared', etag: 'r1' });
    expect(sent(`PUT ${BASE}/data/rules/blocked`)).toEqual([{ rows: [], note: 'Cleared' }]);
    expect(h.api.calls(`PUT ${BASE}/data/rules/blocked`)[0]!.headers['if-match']).toBe('r1');
  });

  it('previews variant rules', async () => {
    h.api.on(`POST ${BASE}/data/variant-rules/preview`, () => ({ body: { ok: true } }));
    await call('agent_variant_rules_test', { slug: 'qualify', mode: 'preview', body: { form: { place: 'end' } } });
    expect(sent(`POST ${BASE}/data/variant-rules/preview`)).toEqual([{ form: { place: 'end' } }]);
  });
});
