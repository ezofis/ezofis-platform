import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { connect, sessionBody, startHarness, structured, type Harness } from './helpers.js';

const TOOLS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'generated', 'tools.json');
const AGENT = '/api/agent-builder/agents/qualify';
const TABLE = '3f1c2c1e-0000-4000-8000-000000000001';
const BY_HAND = '3f1c2c1e-0000-4000-8000-000000000002';
const ROW = '3f1c2c1e-0000-4000-8000-000000000002';

describe('tools that keep up with the web app', () => {
  let h: Harness;
  beforeEach(async () => {
    h = await startHarness({ MCP_TOOLS_PATH: TOOLS });
    h.api.session = sessionBody({ permissions: { is_admin: true, agent_builder_actions: ['read', 'write'], categories: ['mcp'] } });
    h.api.on(`GET ${AGENT}`, () => ({ body: { name: 'Qualify', etag: 'v1', save: { mode: 'draft' }, used_by: { count: 2 } } }));
    h.api.on(`GET ${AGENT}/draft/settings`, () => ({ body: { mode: 'draft' } }));
    h.api.on(`PUT ${AGENT}/draft/sections/output`, () => ({ body: { etag: 'v2', outcome: 'draft' } }));
    h.api.on(`GET /api/data-tables/${TABLE}`, () => ({ body: { name: 'Vendors', rowCount: 42, source: { type: 'QUICKBOOKS' } } }));
    h.api.on(`GET /api/data-tables/${BY_HAND}`, () => ({ body: { name: 'Prices', rowCount: 3, source: { type: 'MANUAL' } } }));
    h.api.on(`POST /api/data-tables/${BY_HAND}/sync`, () => ({ body: { id: BY_HAND } }));
    h.api.on(`GET /api/data-tables/${TABLE}/deleted`, () => ({ body: { id: TABLE, name: 'Old prices', rowCount: 3 } }));
    h.api.on('POST /api/data-tables', () => ({ status: 201, body: { id: TABLE, name: 'Prices' } }));
    h.api.on(`PATCH /api/data-tables/${TABLE}`, () => ({ body: { id: TABLE, name: 'Suppliers' } }));
    h.api.on(`DELETE /api/data-tables/${TABLE}`, () => ({ status: 204 }));
    h.api.on(`POST /api/data-tables/${TABLE}/sync`, () => ({ body: { id: TABLE } }));
    h.api.on(`GET /api/data-tables/${TABLE}/usage`, () => ({
      body: { agents: [{ name: 'Price checker' }], workflows: [], inUse: true, summary: '1 agent (Price checker)' },
    }));
    h.api.on('GET /api/data-tables/deleted', () => ({ body: [{ id: TABLE, name: 'Old prices', rowCount: 3 }] }));
    h.api.on(`POST /api/data-tables/${TABLE}/restore`, () => ({ body: { id: TABLE, name: 'Old prices' } }));
    h.api.on(`GET /api/data-tables/${TABLE}/job`, () => ({ body: { kind: 'SYNC', status: 'RUNNING', rows: 10 } }));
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

  it('creates a table without asking, and asks before renaming, syncing or deleting one', async () => {
    const created = await call('data_table_create', {
      name: 'Prices',
      columns: [{ label: 'Code', type: 'TEXT', required: true }],
      source: { type: 'MANUAL' },
      access: [],
    });
    expect(created['needs_confirmation']).toBeUndefined();
    expect(h.api.calls('POST /api/data-tables')).toHaveLength(1);

    const rename = await call('data_table_rename', { id: TABLE, name: 'Suppliers' });
    expect(rename['needs_confirmation']).toBe(true);
    expect(rename['summary']).toContain('Vendors');
    expect(rename['summary']).toContain('Suppliers');
    expect(h.api.calls(`PATCH /api/data-tables/${TABLE}`)).toHaveLength(0);
    await call('data_table_rename', { id: TABLE, name: 'Suppliers', confirm: rename['confirm_token'] });
    expect(h.api.calls(`PATCH /api/data-tables/${TABLE}`)).toHaveLength(1);

    const sync = await call('data_table_sync', { id: TABLE });
    expect(sync['needs_confirmation']).toBe(true);
    expect(h.api.calls(`POST /api/data-tables/${TABLE}/sync`)).toHaveLength(0);

    const del = await call('data_table_delete', { id: TABLE });
    expect(del['needs_confirmation']).toBe(true);
    expect(del['summary']).toContain('Vendors');
    expect(del['summary']).toContain('42');
    expect(del['summary']).toContain('1 agent (Price checker)');
    expect(del['summary']).toContain('data_table_restore');
    // It can be brought back, so it does not claim to be final.
    expect(String(del['summary'])).not.toContain('cannot be undone');

    // A table filled by hand has nothing to reload: the person is not asked.
    const handSync = await call('data_table_sync', { id: BY_HAND });
    expect(handSync['needs_confirmation']).toBeUndefined();
    expect(JSON.stringify(handSync)).toContain('filled by hand');
    expect(h.api.calls(`POST /api/data-tables/${BY_HAND}/sync`)).toHaveLength(0);
    expect(h.api.calls(`DELETE /api/data-tables/${TABLE}`)).toHaveLength(0);
  });

  it('reads the progress of an import or sync without asking', async () => {
    const job = await call('data_table_job', { id: TABLE });
    expect(job['needs_confirmation']).toBeUndefined();
    expect(JSON.stringify(job)).toContain('RUNNING');
  });

  it('shows what uses a table, lists deleted tables, and asks before bringing one back', async () => {
    const usage = await call('data_table_usage', { id: TABLE });
    expect(usage['needs_confirmation']).toBeUndefined();
    expect(JSON.stringify(usage)).toContain('Price checker');

    const deleted = await call('data_tables_deleted', {});
    expect(JSON.stringify(deleted)).toContain('Old prices');

    const restore = await call('data_table_restore', { id: TABLE });
    expect(restore['needs_confirmation']).toBe(true);
    expect(restore['summary']).toContain('Old prices');
    expect(restore['summary']).not.toContain(TABLE);
    expect(h.api.calls(`POST /api/data-tables/${TABLE}/restore`)).toHaveLength(0);
    await call('data_table_restore', { id: TABLE, confirm: restore['confirm_token'] });
    expect(h.api.calls(`POST /api/data-tables/${TABLE}/restore`)).toHaveLength(1);
  });
});
