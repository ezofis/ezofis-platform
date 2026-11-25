import authUserStore from '@/stores/authUserStore'
import { axiosV6 } from '../axios'

/**
 * Publish readiness of one agent (contracts/agent-builder/evaluation-api.md,
 * "Publish readiness"). The server decides the state and writes the reasons
 * in plain words; this file only reshapes the answer. It also holds the one
 * publish call the gate bar makes (`POST agent-versions/{id}/publish`).
 */

const BASE = '/agent-builder'

export interface PublishReadiness {
  /** True only when the state is passing. */
  canPublish: boolean
  /** False when the server runs this agent without the gate. */
  gateEnabled: boolean
  /** One plain sentence. */
  headline: string
  reasons: ReadinessReason[]
  state: ReadinessState
  version: ReadinessVersion | null
}

/** What the screen offers next to a reason; null when there is nothing to do. */
export type ReadinessAction = 'add_cases' | 'fix_cases' | 'run_evaluation'

export interface ReadinessReason {
  action: ReadinessAction | null
  code: string
  text: string
}

export type ReadinessState = 'blocked' | 'passing' | 'published'

export interface ReadinessVersion {
  id: string
  number: number
  state: string
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Raw = Record<string, any>

const tenantHeaders = () => {
  const store = authUserStore.getState()
  const tenantId =
    store.session?.tenantId ||
    (store.identity as { tenantId?: string } | null)?.tenantId ||
    ''
  return { 'X-Tenant-Id': tenantId }
}

const STATES: ReadinessState[] = ['blocked', 'passing', 'published']
const ACTIONS: ReadinessAction[] = ['add_cases', 'fix_cases', 'run_evaluation']

const pick = (raw: Raw, camel: string, snake: string) =>
  raw?.[camel] ?? raw?.[snake]

export const normalizeReadiness = (raw: Raw): PublishReadiness => {
  const state = STATES.includes(raw?.state) ? raw.state : 'blocked'
  const v = raw?.version
  const gate = pick(raw, 'gateEnabled', 'gate_enabled')
  return {
    canPublish:
      state === 'passing' && Boolean(pick(raw, 'canPublish', 'can_publish')),
    gateEnabled: gate === undefined ? true : Boolean(gate),
    headline: String(raw?.headline ?? ''),
    reasons: (Array.isArray(raw?.reasons) ? raw.reasons : []).map((r: Raw) => ({
      action: ACTIONS.includes(r?.action) ? r.action : null,
      code: String(r?.code ?? ''),
      text: String(r?.text ?? ''),
    })),
    state,
    version:
      v && typeof v === 'object'
        ? {
            id: String(v.id ?? ''),
            number: Number(v.number) || 0,
            state: String(v.state ?? ''),
          }
        : null,
  }
}

export const getPublishReadiness = async (
  slug: string,
): Promise<PublishReadiness> => {
  const { data } = await axiosV6({
    headers: tenantHeaders(),
    method: 'GET',
    // The Evaluation tab reads the same URL at the same time; keep both calls.
    skipCancellation: true,
    url: `${BASE}/agents/${encodeURIComponent(slug)}/publish-readiness`,
  })
  return normalizeReadiness(data ?? {})
}

/** Publishes one version. A gate refusal is a 409 `publish_gate_failed`. */
export const publishAgentVersion = async (versionId: string) => {
  await axiosV6({
    data: {},
    headers: tenantHeaders(),
    method: 'POST',
    url: `${BASE}/agent-versions/${encodeURIComponent(versionId)}/publish`,
  })
}

export const readinessKey = (slug: string) =>
  ['agent-builder', 'publish-readiness', slug] as const
