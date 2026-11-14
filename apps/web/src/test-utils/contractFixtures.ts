// Reads a contract fixture (contracts/agent-builder/fixtures/<rel>) from the repo root at test time. Tests use this instead of a static JSON
// import because the Docker web build has only apps/web as its context: a static import of ../contracts would fail `tsc` there.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const root = join(
  process.cwd(),
  '..',
  '..',
  'contracts',
  'agent-builder',
  'fixtures',
)

export const loadContractFixture = <T = unknown>(rel: string): T =>
  JSON.parse(readFileSync(join(root, rel), 'utf8')) as T
