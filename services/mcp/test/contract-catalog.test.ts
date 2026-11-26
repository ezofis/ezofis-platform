import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { Catalog, type CatalogFile } from '../src/catalog.js';
import { buildRequest } from '../src/executor.js';

/**
 * The generator's catalogue (slice S2, contracts/mcp/generated/tools.json). Skipped until that file exists;
 * MCP_CONTRACT_TOOLS points at another copy (for example a sibling worktree).
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const source = process.env['MCP_CONTRACT_TOOLS'] ?? path.resolve(here, '../../../contracts/mcp/generated/tools.json');
const present = existsSync(source);

/** A value for every required input, shaped by its schema, so each tool's HTTP mapping can be built. */
function sample(schema: Record<string, unknown>, name: string): unknown {
  const type = Array.isArray(schema['type']) ? schema['type'][0] : schema['type'];
  if (Array.isArray(schema['enum'])) return schema['enum'][0];
  if (type === 'integer' || type === 'number') return 7;
  if (type === 'boolean') return false;
  if (type === 'array') return [];
  if (type === 'object') return {};
  if (name === 'kind') return 'table';
  if (name === 'mode') return 'preview';
  return `x-${name}`;
}

describe.skipIf(!present)('generated catalogue (S2)', () => {
  const file = present ? (JSON.parse(readFileSync(source, 'utf8')) as CatalogFile) : ({ version: 0, tools: [] } as CatalogFile);
  const catalog = present ? new Catalog(file) : undefined;

  it('loads and passes the start-up checks', () => {
    expect(catalog!.tools.length).toBeGreaterThan(0);
  });

  it('every poll kind is one job_wait knows (no hint dropped at start)', () => {
    expect(catalog!.warnings).toEqual([]);
  });

  it('every confirming tool takes confirm as the token string, never a boolean', () => {
    for (const t of catalog!.tools) {
      const confirm = (t.inputSchema.properties as Record<string, { type?: string }>)['confirm'];
      if (catalog!.meta(t).confirm === 'never') expect(confirm, t.name).toBeUndefined();
      else expect(confirm?.type, t.name).toBe('string');
    }
  });

  it('builds a request for every tool from its required inputs, with every route parameter filled', () => {
    for (const t of catalog!.tools) {
      const props = (t.inputSchema.properties ?? {}) as Record<string, Record<string, unknown>>;
      const args: Record<string, unknown> = {};
      for (const r of (t.inputSchema.required as string[] | undefined) ?? []) args[r] = sample(props[r] ?? {}, r);
      const m = catalog!.meta(t);
      const r = buildRequest(m, args);
      expect('request' in r ? r.request.path : r.error.message, t.name).toMatch(/^\/api\/[^{}]*( \(polled\))?$/);
    }
  });

  it('never shows a tenant parameter', () => {
    for (const t of catalog!.tools) expect(Object.keys(t.inputSchema.properties ?? {}).join(','), t.name).not.toMatch(/tenant/i);
  });

  it('the copy baked into the image matches the contract', () => {
    if (process.env['MCP_CONTRACT_TOOLS']) return; // Only meaningful for the repo's own contract file.
    const baked = readFileSync(path.resolve(here, '../generated/tools.json'), 'utf8');
    expect(baked, 'run `npm run catalog` in services/mcp and commit generated/tools.json').toBe(readFileSync(source, 'utf8'));
  });
});
