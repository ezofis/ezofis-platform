#!/usr/bin/env node
// Generates the synthetic test data of the MCP end-to-end run (design 12.2, slice S11).
// Everything here is made up: people are @example.com, companies and amounts are invented. Never put customer data here.
// The output is deterministic (no dates, no random values), so re-running it gives byte-identical files.
//
//   node e2e/make-data.mjs        writes e2e/data/**
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PEOPLE, INVOICES, REQUEST_PDF, INJECTION_PDF, buildPdf, invoiceLines } from './lib.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, 'data');

function write(rel, data) {
  const path = join(out, rel);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, data);
  console.log(`wrote e2e/data/${rel} (${data.length} bytes)`);
}

write('people.json', `${JSON.stringify({ note: 'Synthetic test people for the MCP E2E run. Not real.', people: PEOPLE }, null, 2)}\n`);
write('invoices.json', `${JSON.stringify({ note: 'Synthetic invoices. Not real.', invoices: INVOICES }, null, 2)}\n`);

for (const inv of INVOICES) write(`invoices/${inv.file}`, buildPdf(invoiceLines(inv)));
write(`request/${REQUEST_PDF.file}`, buildPdf(REQUEST_PDF.lines));
write(`injection/${INJECTION_PDF.file}`, buildPdf(INJECTION_PDF.lines));
