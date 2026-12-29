import { axiosV6 } from '../axios'

/**
 * A tenant administrator's own AI models for Agent Builder. The tenant is
 * taken from the token by the server; keys are sent once and never returned.
 */

const BASE = '/agent-builder/models'

export interface AgentModel {
  api_version: null | string
  deployment: string
  enabled: boolean
  endpoint: string
  has_key: boolean
  id: string
  is_default: boolean
  key_hint: null | string
  label: string
  last_test_at: null | string
  last_test_ok: boolean | null
  provider: AgentModelProvider
}

export interface AgentModelInput {
  deployment: string
  endpoint: string
  label: string
  provider: AgentModelProvider
  api_key?: string
  api_version?: string
}

export type AgentModelProvider = 'azure-openai' | 'openai-compatible'

export const agentModelProviders: {
  id: string
  name: string
  value: string
}[] = [
  { id: 'azure-openai', name: 'Azure OpenAI', value: 'azure-openai' },
  {
    id: 'openai-compatible',
    name: 'OpenAI compatible',
    value: 'openai-compatible',
  },
]

export const agentModelsKey = ['agent-builder', 'models'] as const

export const agentModelsApi = {
  clearDefault: () => axiosV6.post(`${BASE}/clear-default`),
  create: (body: AgentModelInput) => axiosV6.post(BASE, body),
  list: async () =>
    (await axiosV6.get<{ models?: AgentModel[] }>(BASE)).data.models ?? [],
  makeDefault: (id: string) => axiosV6.post(`${BASE}/${id}/default`),
  remove: (id: string) => axiosV6.delete(`${BASE}/${id}`),
  test: async (id: string) =>
    (
      await axiosV6.post<{ error: null | string; ok: boolean }>(
        `${BASE}/${id}/test`,
      )
    ).data,
  update: (
    id: string,
    body: Partial<AgentModelInput> & { enabled?: boolean },
  ) => axiosV6.patch(`${BASE}/${id}`, body),
}

/** The service's own explanation (`detail`), when it sent one in words. */
export const agentModelError = (e: unknown): null | string => {
  const detail = (e as { response?: { data?: { detail?: unknown } } })?.response
    ?.data?.detail
  return typeof detail === 'string' ? detail : null
}
