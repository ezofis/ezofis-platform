import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { connect, sessionBody, startHarness, structured, type Harness } from './helpers.js';

const TOOLS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'generated', 'tools.json');
const AGENT = '/api/agent-builder/agents/qualify';
const TABLE = '3f1c2c1e-0000-4000-8000-000000000001';
const ROW = '3f1c2c1e-0000-4000-8000-000000000002';

describe('tools that keep up with the web app', () => {
  let h: Harness;
  beforeEach(async () => {
    h = await startHarness({ MCP_TOOLS_PATH: TOOLS });
    h.api.session = sessionBody({ permissions: { is_admin: true, agent_builder_actions: ['read', 'write'], categories: ['mcp'] } });
    h.api.on(`GET ${AGENT}`, () => ({ body: { name: 'Qualify', etag: 'v1', save: { mode: 'draft' }, used_by: { count: 2 } } }));
    h.api.on(`GET ${AGENT}/draft/settings`, () => ({ body: { mode: 'draft' } }));
    h.api.on(`PUT ${AGENT}/draft/sections/output`, () => ({ body: { etag: 'v2', outcome: 'draft' } }));
    h.api.on(`GET /api/data-tables/${TABLE}`, () => ({ body: { name: 'Vendors' } }));
    h.api.on(`POST /api/data-tables/${TABLE}/rows`, () => ({ body: { id: ROW } }));
    h.api.on(`POST /api/data-tables/${TABLE}/rows/delete`, () => ({ status: 204 }));
    h.api.on(`GET /api/data-tables/${TABLE}/changes`, () => ({
      body: { items: [{ action: 'update', changedBy: 'Ana via MCP (Claude, key …6515)' }], total: 1, page: 1, pageSize: 50 },
    }));
    h.api.on(`GET /api/data-tables/${TABLE}/rows/${ROW}/history`, () => ({
      body: { items: [{ action: 'add', changedBy: 'Agent price-updater' }], total: 1, page: 1, pageSize: 50 },
    }));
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

  it('saves output fields, a field table included', async () => {
    const value = { fields: [{ path: 'lines.quantity', type: 'number' }] };
    await call('agent_section_set', { slug: 'qualify', section: 'output', etag: 'v1', value });
    expect(h.api.calls(`PUT ${AGENT}/draft/sections/output`)[0]!.body).toMatchObject({ value });
  });

  it('asks before adding a table row, with the table name and values', async () => {
    const args = { id: TABLE, values: { name: 'Acme' } };
    const asked = await call('data_table_row_add', args);
    expect(asked['needs_confirmation']).toBe(true);
    expect(asked['summary']).toContain('Vendors');
    expect(asked['summary']).toContain('Acme');
    expect(h.api.calls(`POST /api/data-tables/${TABLE}/rows`)).toHaveLength(0);
    await call('data_table_row_add', { ...args, confirm: asked['confirm_token'] });
    expect(h.api.calls(`POST /api/data-tables/${TABLE}/rows`)).toHaveLength(1);
  });

  it('asks before deleting table rows', async () => {
    const asked = await call('data_table_rows_delete', { id: TABLE, rowIds: [ROW] });
    expect(asked['needs_confirmation']).toBe(true);
    expect(asked['summary']).toContain(ROW);
    expect(h.api.calls(`POST /api/data-tables/${TABLE}/rows/delete`)).toHaveLength(0);
  });

  it('reads who changed a table and a row, without asking', async () => {
    const changes = await call('data_table_changes', { id: TABLE });
    expect(changes['needs_confirmation']).toBeUndefined();
    expect(JSON.stringify(changes)).toContain('via MCP');
    const history = await call('data_table_row_history', { id: TABLE, rowId: ROW });
    expect(JSON.stringify(history)).toContain('Agent price-updater');
    expect(h.api.calls(`GET /api/data-tables/${TABLE}/rows/${ROW}/history`)).toHaveLength(1);
  });
});
