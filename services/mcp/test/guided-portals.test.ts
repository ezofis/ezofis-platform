import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Catalog } from '../src/catalog.js';
import { PORTAL_TOOLS } from '../src/guided/portals.js';
import { withGuidedTools } from '../src/guided/index.js';
import { connect, sessionBody, startHarness, structured, type Harness } from './helpers.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const TOOLS = path.resolve(here, '..', 'generated', 'tools.json');
const ROUTES = path.resolve(here, '..', '..', '..', 'contracts', 'mcp', 'generated', 'routes.json');
const shape = (route: string) => route.replace(/\{[^}]+\}/g, '{}').toLowerCase();

const routes = (JSON.parse(readFileSync(ROUTES, 'utf8')) as { routes: { method: string; route: string; safety: string; toolset: string; tools: string[] }[] }).routes;

describe('portal tools', () => {
  it('match the manifest: every tool has its route and class, and every portal route has its tool', () => {
    for (const t of PORTAL_TOOLS) {
      const m = t._meta['ezofis/mcp'];
      const entry = routes.find((r) => r.method === m.method && shape(r.route) === shape(m.route));
      expect(entry, t.name).toBeDefined();
      expect(entry).toMatchObject({ safety: m.safety, toolset: 'portals' });
      expect(entry!.tools).toContain(t.name);
    }
    const all = routes.filter((r) => r.toolset === 'portals');
    expect(all.flatMap((r) => r.tools).sort()).toEqual(PORTAL_TOOLS.map((t) => t.name).sort());
    expect(withGuidedTools(Catalog.fromFile(TOOLS)).byName.has('portal_publish')).toBe(true);
  });

  describe('calls', () => {
    let h: Harness;
    beforeEach(async () => {
      h = await startHarness({ MCP_TOOLS_PATH: TOOLS });
      h.api.session = sessionBody({ permissions: { is_admin: true, agent_builder_actions: [], categories: ['mcp'] } });
      h.api.on('GET /api/portals/P1', () => ({
        body: { portal_id: 'P1', name: 'Vendors', url: 'https://web.example.com/portals/1', reach: 'Anyone with the link can sign in.', live: false },
      }));
      h.api.on('POST /api/portals/P1/publish', () => ({ body: { etag: 'e2' } }));
    });
    afterEach(async () => {
      await h.stop();
    });

    it('asks before publishing, naming the address and who can reach it, then sends the etag', async () => {
      const { client } = await connect(h);
      const publish = async (extra: object = {}) =>
        structured(await client.callTool({ name: 'ezofis_call_tool', arguments: { name: 'portal_publish', arguments: { portal_id: 'P1', etag: 'e1', ...extra } } }));

      const asked = await publish();
      expect(asked).toMatchObject({ needs_confirmation: true, action: 'portal_publish' });
      expect(JSON.stringify(asked)).toContain('https://web.example.com/portals/1');
      expect(JSON.stringify(asked)).toContain('Anyone with the link');
      expect(h.api.calls('POST /api/portals/P1/publish')).toHaveLength(0);

      await publish({ confirm: asked['confirm_token'] });
      const [call] = h.api.calls('POST /api/portals/P1/publish');
      expect(call!.headers['if-match']).toBe('e1');
      await client.close();
    });

    it('are for administrators only', async () => {
      h.api.session = sessionBody();
      const { client } = await connect(h);
      const refused = structured(await client.callTool({ name: 'ezofis_call_tool', arguments: { name: 'portal_get', arguments: { portal_id: 'P1' } } }));
      expect(JSON.stringify(refused)).toContain('Only administrators');
      expect(h.api.calls('GET /api/portals/P1')).toHaveLength(0);
      await client.close();
    });
  });
});
