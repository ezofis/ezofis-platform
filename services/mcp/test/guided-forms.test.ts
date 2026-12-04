import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Catalog } from '../src/catalog.js';
import { FORM_TOOLS } from '../src/guided/forms.js';
import { withGuidedTools } from '../src/guided/index.js';
import { connect, startHarness, structured, type Harness } from './helpers.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const TOOLS = path.resolve(here, '..', 'generated', 'tools.json');
const ROUTES = path.resolve(here, '..', '..', '..', 'contracts', 'mcp', 'generated', 'routes.json');
const shape = (route: string) => route.replace(/\{[^}]+\}/g, '{}').toLowerCase();

const routes = (JSON.parse(readFileSync(ROUTES, 'utf8')) as { routes: { method: string; route: string; safety: string; toolset: string; tools: string[] }[] }).routes;

describe('form field tools', () => {
  it('match the manifest: every tool has its route and class, and every design route has its tool', () => {
    for (const t of FORM_TOOLS) {
      const m = t._meta['ezofis/mcp'];
      const entry = routes.find((r) => r.method === m.method && shape(r.route) === shape(m.route));
      expect(entry, t.name).toBeDefined();
      expect(entry).toMatchObject({ safety: m.safety, toolset: 'forms' });
      expect(entry!.tools).toContain(t.name);
    }
    const design = routes.filter((r) => r.toolset === 'forms' && shape(r.route).includes('/design'));
    expect(design.flatMap((r) => r.tools).sort()).toEqual(FORM_TOOLS.map((t) => t.name).sort());
  });

  it('are added to the catalogue only when it has the forms toolset', () => {
    const real = withGuidedTools(Catalog.fromFile(TOOLS));
    expect(real.byName.has('form_field_add')).toBe(true);
    const none = new Catalog({ version: '1', tools: [] });
    expect(withGuidedTools(none).byName.has('form_field_add')).toBe(false);
  });

  describe('calls', () => {
    let h: Harness;
    let live = true;
    beforeEach(async () => {
      live = true;
      h = await startHarness({ MCP_TOOLS_PATH: TOOLS });
      h.api.on('GET /api/forms/F1/design', () => ({ body: { form_id: 'F1', name: 'Purchase request', live, published_workflows: live ? 'Purchasing' : 'none' } }));
      h.api.on('POST /api/forms/F1/design/fields', () => ({ body: { etag: 'e2', headline: 'Added.' } }));
    });
    afterEach(async () => {
      await h.stop();
    });

    const args = { form_id: 'F1', etag: 'e1', type: 'SHORT_TEXT', label: 'Reason' };
    const add = async (client: Awaited<ReturnType<typeof connect>>['client'], extra: object = {}) =>
      structured(await client.callTool({ name: 'ezofis_call_tool', arguments: { name: 'form_field_add', arguments: { ...args, ...extra } } }));

    it('asks first when a published workflow uses the form, then sends the etag as If-Match', async () => {
      const { client } = await connect(h);
      const asked = await add(client);
      expect(asked).toMatchObject({ needs_confirmation: true, action: 'form_field_add' });
      expect(JSON.stringify(asked)).toContain('Purchasing');
      expect(h.api.calls('POST /api/forms/F1/design/fields')).toHaveLength(0);

      await add(client, { confirm: asked['confirm_token'] });
      const [call] = h.api.calls('POST /api/forms/F1/design/fields');
      expect(call!.headers['if-match']).toBe('e1');
      expect(call!.body).toEqual({ type: 'SHORT_TEXT', label: 'Reason' });
      await client.close();
    });

    it('does not ask for a form no published workflow uses', async () => {
      live = false;
      const { client } = await connect(h);
      await add(client);
      expect(h.api.calls('POST /api/forms/F1/design/fields')).toHaveLength(1);
      await client.close();
    });
  });
});
