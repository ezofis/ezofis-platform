// Loads the P2-0 contract fixtures (contracts/agent-builder/fixtures) for tests.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type {
  AgentRunEnvelope,
  AgentVersionSummary,
  InstanceAgentRun,
} from '@/api/v6/agentRuns'

const root = join(
  process.cwd(),
  '..',
  '..',
  'contracts',
  'agent-builder',
  'fixtures',
)
const load = <T>(rel: string): T =>
  JSON.parse(readFileSync(join(root, rel), 'utf8')) as T

export const envelope = (name: string) =>
  load<AgentRunEnvelope>(`envelopes/${name}.json`)

export const versionSummary = (slug: 'document-preparation' | 'ftl-qualify') =>
  load<AgentVersionSummary>(`responses/version-summary.${slug}.json`)

export const instanceRuns = () =>
  load<{ runs: InstanceAgentRun[] }>(
    'responses/instance-agent-runs.response.json',
  ).runs
