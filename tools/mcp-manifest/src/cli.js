#!/usr/bin/env node
// node src/cli.js generate   check the manifest and write contracts/mcp/generated/{tools,routes}.json
// node src/cli.js check      check the manifest and fail when the committed outputs are out of date
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findRoot, paths, run, serialize } from './generate.js';

const command = process.argv[2];
if (!['generate', 'check'].includes(command)) {
  console.error('usage: node src/cli.js generate|check');
  process.exit(2);
}

const root = findRoot(path.dirname(fileURLToPath(import.meta.url)));
const p = paths(root);
const result = run(root);
const gh = !!process.env.GITHUB_ACTIONS;

for (const w of result.warnings) console.log(gh ? `::warning::${w}` : `warning: ${w}`);
for (const e of result.errors) console.log(gh ? `::error::${e}` : `error: ${e}`);

const s = result.stats;
console.log(`\n${s.routes} routes: ${s.in} in, ${s.out} out. Tools: ${result.tools.tools.length}. Allow-listed routes: ${result.routes.routes.length}.`);
for (const t of result.tools.toolsets) console.log(`  ${t.name.padEnd(16)} ${t.status.padEnd(7)} ${String(t.tools).padStart(3)} tools`);

if (result.errors.length) {
  console.log(`\n${result.errors.length} problem(s). See contracts/mcp/README.md.`);
  process.exit(1);
}

const outputs = [
  [p.tools, serialize(result.tools)],
  [p.routes, serialize(result.routes)],
];
if (fs.existsSync(p.apiRoutesCopy)) outputs.push([p.apiRoutesCopy, serialize(result.routes)]);
if (command === 'generate') {
  for (const [file, text] of outputs) fs.writeFileSync(file, text);
  console.log(`\nWrote ${outputs.map(([f]) => path.relative(root, f)).join(', ')}.`);
} else {
  const stale = outputs.filter(([file, text]) => !fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== text);
  if (stale.length) {
    for (const [file] of stale) {
      const msg = `${path.relative(root, file)} is out of date. Run \`npm run generate\` in tools/mcp-manifest and commit the result.`;
      console.log(gh ? `::error::${msg}` : `error: ${msg}`);
    }
    process.exit(1);
  }
  console.log('\nManifest checks pass and the generated files are up to date.');
}
