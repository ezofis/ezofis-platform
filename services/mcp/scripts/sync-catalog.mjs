// Copies the generated tool catalogue from contracts/mcp/generated/tools.json (slice S2's generator output) into
// services/mcp/generated/tools.json, which the Docker image bakes in (its build context is services/mcp only).
// Run `npm run catalog` after the manifest changes and commit the copy; the "catalogue in sync" test checks it.
import { copyFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const source = path.resolve(here, '../../../contracts/mcp/generated/tools.json');
const target = path.resolve(here, '../generated/tools.json');
if (!existsSync(source)) {
  console.error(`No ${path.relative(process.cwd(), source)} yet: keeping the committed generated/tools.json.`);
  process.exit(0);
}
copyFileSync(source, target);
console.log(`Copied ${source} -> ${target}`);
