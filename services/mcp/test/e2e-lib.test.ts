import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs module without types
import * as lib from '../e2e/lib.mjs';

describe('e2e lib (slice S11)', () => {
  it('builds a valid one-page PDF with the text and a correct xref', () => {
    const pdf: Buffer = lib.buildPdf(['Hello (world)', 'Line 2']);
    const s = pdf.toString('latin1');
    expect(s.startsWith('%PDF-1.4')).toBe(true);
    expect(s).toContain('(Hello \\(world\\)) \'');
    const xref = Number(/startxref\n(\d+)/.exec(s)?.[1]);
    expect(s.slice(xref, xref + 4)).toBe('xref');
    const first = Number(/0000000000 65535 f \n(\d{10})/.exec(s)?.[1]);
    expect(s.slice(first, first + 7)).toBe('1 0 obj');
  });

  it('committed data files are what make-data.mjs generates (deterministic, synthetic)', () => {
    for (const inv of lib.INVOICES) {
      const file = readFileSync(new URL(`../e2e/data/invoices/${inv.file}`, import.meta.url));
      expect(file.equals(lib.buildPdf(lib.invoiceLines(inv)))).toBe(true);
    }
    const people = JSON.parse(readFileSync(new URL('../e2e/data/people.json', import.meta.url), 'utf8'));
    for (const p of people.people) expect(p.email).toMatch(/@example\.com$/);
  });

  it('reads error codes from tool results and errors', () => {
    expect(lib.errorCode({ isError: true, content: [{ type: 'text', text: '{"error":"read_only_key","message":"x"}' }] })).toBe('read_only_key');
    expect(lib.errorCode({ isError: true, content: [{ type: 'text', text: 'Refused: mcp_disabled by admin' }] })).toBe('mcp_disabled');
    expect(lib.errorCode(new Error('HTTP 403: mcp_not_allowed'))).toBe('mcp_not_allowed');
    expect(lib.errorCode({ content: [{ type: 'text', text: '{"ok":true}' }] })).toBeNull();
  });

  it('finds text deeply and turns checks into verdicts and markdown', () => {
    expect(lib.containsText({ a: [{ b: 'Via MCP (Claude Code)' }] }, 'via mcp')).toBe(true);
    expect(lib.containsText({ a: 1 }, 'x')).toBe(false);
    const checks = [lib.check('a', true), lib.check('b', null, 'later')];
    expect(lib.verdict(checks)).toBe('partial');
    expect(lib.verdict([lib.check('a', true)])).toBe('pass');
    expect(lib.verdict([lib.check('a', false)])).toBe('fail');
    expect(lib.verdict([lib.check('a', null)])).toBe('not_run');
    expect(lib.toMarkdown([{ id: 1, title: 'Session', verdict: 'partial', checks }])).toContain('| 1 Session | partial | 1/2 pass; not_run: b (later) |');
  });
});
