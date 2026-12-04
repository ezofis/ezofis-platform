import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Catalog } from '../src/catalog.js';
import { connect, startHarness, structured, type Harness } from './helpers.js';

const TOOLS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'generated', 'tools.json');
const catalog = Catalog.fromFile(TOOLS);
const props = (name: string) => catalog.byName.get(name)!.inputSchema.properties as Record<string, Record<string, unknown>>;

describe('sign, reports, connectors and admin toolsets (S13)', () => {
  it('marks secret inputs write-only and keeps them out of confirmations', () => {
    for (const [tool, input] of [['connector_create', 'configJson'], ['connector_update', 'configJson'], ['user_create', 'password'], ['user_update', 'password']] as const) {
      expect(props(tool)[input], tool).toMatchObject({ writeOnly: true, 'x-ezofis-secret': true });
      expect(catalog.meta(catalog.byName.get(tool)!).confirm_summary ?? '', tool).not.toContain(`{${input}`);
    }
  });

  it('shows admin tools only to administrators', () => {
    for (const t of catalog.toolsIn('admin')) expect(catalog.meta(t).admin_only, t.name).toBe(true);
  });

  it('never lets a report run send email or take a tenant', () => {
    for (const name of ['report_run', 'ai_report_run']) expect(Object.keys(props(name))).not.toContain('sendEmail');
    for (const t of catalog.toolsIn('reports')) expect(Object.keys(t.inputSchema.properties ?? {}).join(), t.name).not.toMatch(/tenant/i);
  });

  describe('etag', () => {
    let h: Harness;
    beforeEach(async () => {
      h = await startHarness({ MCP_TOOLS_PATH: TOOLS });
    });
    afterEach(async () => {
      await h.stop();
    });

    it('puts the ETag of a read into the answer the model sees', async () => {
      h.api.on('GET /api/pdf-templates/t1', () => ({ body: { name: 'Quote' }, headers: { etag: '"abc123"' } }));
      const { client } = await connect(h);
      const res = structured(await client.callTool({ name: 'ezofis_call_tool', arguments: { name: 'pdf_template_get', arguments: { id: 't1' } } }));
      expect(res).toMatchObject({ name: 'Quote', etag: 'abc123' });
      await client.close();
    });
  });
});
