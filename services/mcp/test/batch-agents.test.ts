import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { connect, sessionBody, startHarness, structured, type ConnectOptions, type Harness } from './helpers.js';

const TOOLS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'generated', 'tools.json');
const BASE = '/api/agent-builder/agents/qualify';
const target = { slug: 'qualify' };

const calls = [
  { name: 'agent_section_set', arguments: { ...target, etag: 'v1', section: 'instructions', value: 'Be brief.' } },
  { name: 'agent_tool_set', arguments: { ...target, kind: 'formula', name: 'margin', tool: { expression: 'a - b' } } },
];

describe('ezofis_batch on an agent', () => {
  let h: Harness;
  let mode: string;
  beforeEach(async () => {
    mode = 'live';
    h = await startHarness({ MCP_TOOLS_PATH: TOOLS });
    h.api.session = sessionBody({ permissions: { is_admin: true, agent_builder_actions: ['read', 'write'], categories: ['mcp'] } });
    h.api.on(`GET ${BASE}`, () => ({ body: { name: 'Qualify', etag: 'v1', save: { mode }, used_by: { count: 2 } } }));
    h.api.on(`PUT ${BASE}/draft/sections/instructions`, () => ({ body: { etag: 'v2' } }));
    h.api.on(`PUT ${BASE}/draft/tools/formula/margin`, () => ({ body: { etag: 'v3' } }));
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

  it('asks once when saves go live, then chains the etag', async () => {
    const prompts: string[] = [];
    const answer = await run({ calls }, { elicit: (m) => (prompts.push(m), { action: 'accept', content: { confirm: true } }) });
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain('agent "Qualify" straight to live');
    expect(prompts[0]).toContain('1. Replace the whole instructions section: Be brief.');
    expect(prompts[0]).toContain('2. Save the formula tool "margin"');
    expect(answer['headline']).toBe('All 2 changes applied.');
    const [tool] = h.api.calls(`PUT ${BASE}/draft/tools/formula/margin`);
    expect(tool!.headers['if-match']).toBe('v2');
    expect(tool!.headers['x-expect-save-mode']).toBeUndefined();
  });

  it('does not ask for drafts, and tells the API they must stay drafts', async () => {
    mode = 'draft';
    const answer = await run({ calls });
    expect(answer['headline']).toBe('All 2 changes applied.');
    expect(h.api.calls(`PUT ${BASE}/draft/sections/instructions`)[0]!.headers['x-expect-save-mode']).toBe('draft');
  });

  it('refuses a starter update, a tool removal and a data save', async () => {
    const starter = { name: 'agent_section_set', arguments: { ...target, etag: 'v1', section: 'starter_update', value: {} } };
    expect((await run({ calls: [starter] }))['error']).toBe('not_batchable');
    for (const name of ['agent_tool_delete', 'agent_data_save', 'agent_definition_put']) {
      expect((await run({ calls: [{ name, arguments: { ...target, etag: 'v1' } }] }))['error']).toBe('not_batchable');
    }
  });
});
