import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { connect, startHarness, structured, type ConnectOptions, type Harness } from './helpers.js';

const TOOLS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'generated', 'tools.json');
const W = '0f8fad5b-d9cb-469f-a165-70867728950e';
const BASE = `/api/workflows/${W}/design`;
const target = { workflow_id: W };

const calls = [
  { name: 'workflow_step_add', arguments: { ...target, etag: 'e1', type: 'approval', name: 'Finance', after_step_id: 'start' } },
  {
    name: 'workflow_step_assignees_set',
    arguments: { ...target, step_id: { from_call: 1, field: 'step_id' }, assignees: [{ kind: 'user', id: 'jordan@example.com' }] },
  },
  { name: 'workflow_disconnect', arguments: { ...target, connection_id: 'c1' } },
];

describe('ezofis_batch on a workflow', () => {
  let h: Harness;
  beforeEach(async () => {
    h = await startHarness({ MCP_TOOLS_PATH: TOOLS });
    h.api.on(`GET ${BASE}`, () => ({
      body: {
        name: 'Enquiry',
        etag: 'e1',
        live: true,
        open_requests: 3,
        steps: [
          { step_id: 'start', name: 'Start', ways_out: [{ way_out: 'Submit', to_step_id: 'review', connection_id: 'c1' }] },
          { step_id: 'review', name: 'Review', ways_out: [] },
        ],
      },
    }));
    h.api.on(`POST ${BASE}/validate`, () => ({ body: { issues: [] } }));
    h.api.on(`POST ${BASE}/steps`, () => ({ body: { etag: 'e2', step: { step_id: 'finance' } } }));
    h.api.on(`PUT ${BASE}/steps/finance/assignees`, () => ({ body: { etag: 'e3' } }));
    h.api.on(`DELETE ${BASE}/connections/c1`, () => ({ body: { etag: 'e4' } }));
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

  it('asks once with step names and applies in order', async () => {
    const prompts: string[] = [];
    const answer = await run({ calls }, { elicit: (m) => (prompts.push(m), { action: 'accept', content: { confirm: true } }) });
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain('3 open requests');
    expect(prompts[0]).toContain('1. Add the approval step "Finance" after "Start"');
    expect(prompts[0]).toContain('2. Set who acts on "Finance" (new in change 1): user jordan@example.com');
    expect(prompts[0]).toContain('3. Remove the "Submit" connection from "Start" to "Review"');
    expect(answer['headline']).toBe('All 3 changes applied.');
    expect(h.api.calls(`DELETE ${BASE}/connections/c1`)[0]!.headers['if-match']).toBe('e3');
  });

  it('refuses ids for people, a removal, and a mix with a form', async () => {
    const byId = { name: 'workflow_step_assignees_set', arguments: { ...target, etag: 'e1', step_id: 'review', assignees: [{ kind: 'user', id: W }] } };
    expect((await run({ calls: [byId] }))['error']).toBe('invalid');
    expect((await run({ calls: [{ name: 'workflow_step_remove', arguments: { ...target, etag: 'e1', step_id: 'review' } }] }))['error']).toBe('not_batchable');
    expect((await run({ calls: [calls[0], { name: 'form_field_move', arguments: { form_id: 'F1', field_id: 'f1' } }] }))['error']).toBe('invalid');
    expect(h.api.calls(`POST ${BASE}/steps`)).toHaveLength(0);
  });
});
