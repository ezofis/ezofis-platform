import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { connect, sessionBody, startHarness, structured, type ConnectOptions, type Harness } from './helpers.js';

const TOOLS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'generated', 'tools.json');
const BASE = '/api/portals/P1';
const target = { portal_id: 'P1' };

const calls = [
  { name: 'portal_page_add', arguments: { ...target, etag: 'e1', kind: 'start_request', settings: { workflow_id: 'W1' } } },
  { name: 'portal_page_add', arguments: { ...target, kind: 'link', title: 'Help', settings: { url: 'https://example.com/help' } } },
  { name: 'portal_page_move', arguments: { ...target, page_id: 'p_about', after_page_id: { from_call: 1, field: 'page_id' } } },
  { name: 'portal_update', arguments: { ...target, name: 'Customer desk' } },
];

describe('ezofis_batch on a portal', () => {
  let h: Harness;
  beforeEach(async () => {
    h = await startHarness({ MCP_TOOLS_PATH: TOOLS });
    h.api.session = sessionBody({ permissions: { is_admin: true, agent_builder_actions: [], categories: ['mcp'] } });
    h.api.on(`GET ${BASE}`, () => ({
      body: {
        name: 'Desk',
        etag: 'e1',
        live: true,
        url: 'https://web.example.com/portals/1',
        reach: 'Anyone with the link can sign in with a code sent to their email.',
        pages: [{ page_id: 'p_about', kind: 'content', title: 'About', settings: { markdown: 'Hello' } }],
      },
    }));
    h.api.on('GET /api/workflows/W1/design', () => ({ body: { name: 'Enquiry' } }));
    let added = 0;
    h.api.on(`POST ${BASE}/pages`, () => {
      added += 1;
      return { body: { etag: `e${added + 1}`, page: { page_id: added === 1 ? 'wf_w1' : 'p_help' } } };
    });
    h.api.on(`POST ${BASE}/pages/p_about/move`, () => ({ body: { etag: 'e4' } }));
    h.api.on(`PATCH ${BASE}`, () => ({ body: { etag: 'e5' } }));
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

  it('asks once, naming the workflow, the link and the pages', async () => {
    const prompts: string[] = [];
    const answer = await run({ calls }, { elicit: (m) => (prompts.push(m), { action: 'accept', content: { confirm: true } }) });
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain('published portal "Desk" at https://web.example.com/portals/1');
    expect(prompts[0]).toContain('Anyone with the link');
    expect(prompts[0]).toContain('1. Add a start-a-request page at the end: starts the workflow "Enquiry"');
    expect(prompts[0]).toContain('2. Add a link page "Help" at the end: link: https://example.com/help');
    expect(prompts[0]).toContain('3. Move the page "About" after "Enquiry" (new in change 1)');
    expect(prompts[0]).toContain('4. Change the portal: new name: "Customer desk"');
    expect(answer['headline']).toBe('All 4 changes applied.');
    expect(h.api.calls(`PATCH ${BASE}`)[0]!.headers['if-match']).toBe('e4');
  });

  it('never batches who can reach the portal, its short name or a removal', async () => {
    for (const change of [{ audience: 'public' }, { slug: 'desk' }]) {
      const answer = await run({ calls: [{ name: 'portal_update', arguments: { ...target, etag: 'e1', ...change } }] });
      expect(answer['error']).toBe('not_batchable');
    }
    const removal = { name: 'portal_page_remove', arguments: { ...target, etag: 'e1', page_id: 'p_about' } };
    expect((await run({ calls: [removal] }))['error']).toBe('not_batchable');
    expect(h.api.calls(`PATCH ${BASE}`)).toHaveLength(0);
  });

  it('refuses a bad link or an unknown page before asking', async () => {
    const bad = { name: 'portal_page_add', arguments: { ...target, etag: 'e1', kind: 'link', title: 'x', settings: { url: 'http://example.com' } } };
    expect((await run({ calls: [bad] }))['error']).toBe('invalid');
    expect((await run({ calls: [{ name: 'portal_page_move', arguments: { ...target, etag: 'e1', page_id: 'nope' } }] }))['error']).toBe('invalid');
    expect(h.api.calls(`POST ${BASE}/pages`)).toHaveLength(0);
  });
});
