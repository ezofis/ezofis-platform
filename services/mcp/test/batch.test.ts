import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { connect, sessionBody, startHarness, structured, type ConnectOptions, type Harness } from './helpers.js';

const TOOLS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'generated', 'tools.json');
const UPDATE = 'PATCH /api/forms/F1/design/fields/f1';
const MOVE = 'POST /api/forms/F1/design/fields/f2/move';

const calls = [
  { name: 'form_field_update', arguments: { form_id: 'F1', etag: 'e1', field_id: 'f1', settings: { width: 'full' } } },
  { name: 'form_field_move', arguments: { form_id: 'F1', field_id: 'f2', after_field_id: 'f1' } },
];

describe('ezofis_batch', () => {
  let h: Harness;
  let live = true;
  beforeEach(async () => {
    live = true;
    h = await startHarness({ MCP_TOOLS_PATH: TOOLS });
    h.api.on('GET /api/forms/F1/design', () => ({
      body: {
        name: 'Enquiry',
        etag: 'e1',
        live,
        published_workflows: live ? 'Incoming enquiry' : 'none',
        panels: [{ panel_id: 'p1', title: 'Main', fields: [{ field_id: 'f1', label: 'Content' }, { field_id: 'f2', label: 'Summary' }] }],
      },
    }));
    h.api.on('POST /api/forms/F1/design/validate', () => ({ body: { ok: true, issues: [] } }));
    h.api.on(UPDATE, () => ({ body: { etag: 'e2', headline: 'Changed.' } }));
    h.api.on(MOVE, () => ({ body: { etag: 'e3', headline: 'Moved.' } }));
  });
  afterEach(async () => {
    await h.stop();
  });

  const run = async (args: object, opts: ConnectOptions = {}) => {
    const { client } = await connect(h, opts);
    const answer = structured(await client.callTool({ name: 'ezofis_batch', arguments: args as Record<string, unknown> }));
    await client.close();
    return answer;
  };
  const writes = () => [...h.api.calls(UPDATE), ...h.api.calls(MOVE)];

  it('asks once with names, then applies in order, passing on its own etag', async () => {
    const prompts: string[] = [];
    const answer = await run({ calls }, { elicit: (m) => (prompts.push(m), { action: 'accept', content: { confirm: true } }) });
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain('1. Change "Content": width: full');
    expect(prompts[0]).toContain('2. Move "Summary" after "Content"');
    expect(prompts[0]).toContain('Incoming enquiry');
    expect(answer['headline']).toBe('All 2 changes applied.');
    expect(h.api.calls(UPDATE)[0]!.headers['if-match']).toBe('e1');
    expect(h.api.calls(MOVE)[0]!.headers['if-match']).toBe('e2');
    expect(h.api.calls(MOVE)[0]!.body).toEqual({ after_field_id: 'f1' });
  });

  it('changes nothing when the person says no', async () => {
    const answer = await run({ calls }, { elicit: () => ({ action: 'decline' }) });
    expect(answer['cancelled']).toBe(true);
    expect(writes()).toHaveLength(0);
  });

  it('gives a token that covers exactly that list in that order', async () => {
    const asked = await run({ calls });
    expect(asked['needs_confirmation']).toBe(true);
    const confirm = asked['confirm_token'];
    const swapped = [calls[1], calls[0]].map((c, i) => ({ ...c!, arguments: { ...c!.arguments, ...(i === 0 ? { etag: 'e1' } : {}) } }));
    expect((await run({ calls: swapped, confirm }))['error']).toBe('confirmation_mismatch');
    expect((await run({ calls: [calls[0]], confirm }))['error']).toBe('confirmation_mismatch');
    expect(writes()).toHaveLength(0);
    expect((await run({ calls, confirm }))['headline']).toBe('All 2 changes applied.');
  });

  it('refuses the whole list when one tool may not be batched', async () => {
    const answer = await run({ calls: [...calls, { name: 'form_field_remove', arguments: { form_id: 'F1', field_id: 'f2' } }] });
    expect(answer['error']).toBe('not_batchable');
    expect(h.api.calls('GET /api/forms/F1/design')).toHaveLength(0);
  });

  it('refuses a read-only key, a stale etag, a second form and too many changes', async () => {
    expect((await run({ calls: [calls[0], { ...calls[1], arguments: { ...calls[1]!.arguments, form_id: 'F2' } }] }))['error']).toBe('invalid');
    expect((await run({ calls: Array.from({ length: 26 }, () => calls[0]) }))['error']).toBeDefined();
    expect((await run({ calls: [{ ...calls[0], arguments: { ...calls[0]!.arguments, etag: 'old' } }] }))['error']).toBe('stale_etag');
    h.api.session = sessionBody({ key: { scope: 'mcp-read', expires_at: '2027-01-01T00:00:00Z', hint: 'a1b2' } });
    await new Promise((r) => setTimeout(r, 5));
    expect((await run({ calls }))['error']).toBe('read_only_key');
    expect(writes()).toHaveLength(0);
  });

  it('refuses before asking when a change would not work', async () => {
    h.api.on('POST /api/forms/F1/design/validate', () => ({ body: { ok: false, issues: [{ text: 'Change 2 (field_move): No such field.', severity: 'error' }] } }));
    const answer = await run({ calls });
    expect(answer['error']).toBe('invalid');
    expect(writes()).toHaveLength(0);
  });

  it('stops at the first failure and says what was applied', async () => {
    live = false;
    h.api.on(MOVE, () => ({ status: 409, body: { error: 'stale_etag' } }));
    const answer = await run({ calls: [...calls, calls[0]] });
    expect(answer['applied']).toMatchObject([{ change: 1 }]);
    expect(answer['failed']).toMatchObject({ change: 2, error: 'stale_etag' });
    expect(answer['not_run']).toMatchObject([{ change: 3 }]);
  });

  it('stops if a form that was a draft is published while it runs', async () => {
    live = false;
    h.api.on(UPDATE, () => ((live = true), { body: { etag: 'e2' } }));
    const answer = await run({ calls });
    expect(answer['stopped']).toBe('form_became_live');
    expect(h.api.calls(MOVE)).toHaveLength(0);
  });

  it('passes a new field id to a later change', async () => {
    live = false;
    h.api.on('POST /api/forms/F1/design/fields', () => ({ body: { etag: 'e2', field: { field_id: 'f9' } } }));
    h.api.on('POST /api/forms/F1/design/fields/f9/move', () => ({ body: { etag: 'e3' } }));
    const answer = await run({
      calls: [
        { name: 'form_field_add', arguments: { form_id: 'F1', etag: 'e1', type: 'SHORT_TEXT', label: 'Reason' } },
        { name: 'form_field_move', arguments: { form_id: 'F1', field_id: { from_call: 1, field: 'field_id' } } },
      ],
    });
    expect(answer['headline']).toBe('All 2 changes applied.');
  });
});
