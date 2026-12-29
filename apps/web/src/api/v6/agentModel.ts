import { axiosV6 } from '../axios'

/**
 * The model one agent runs on (contracts/agent-builder/agent-model-api.md,
 * section 3). The server decides who may change it and which models they may
 * choose; this file only calls the routes.
 */

export interface AgentModelView {
  can_change: boolean
  /** Empty when the caller may not change the model. */
  choices: ModelChoice[]
  /** Set for exactly this agent; null = it follows `default`. */
  chosen: ModelChoice | null
  default: EffectiveModel
  /** What the next run uses. */
  effective: EffectiveModel
  slug: string
}

export interface EffectiveModel {
  label: null | string
  slug: null | string
  source: ModelSource
}

export interface ModelChoice {
  id: string
  label: string
  slug: string
}

export type ModelSource =
  | 'agent'
  | 'agent_builder'
  | 'customer'
  | 'own_model'
  | 'shared_agent'
  | 'system'

const path = (slug: string) =>
  `/agent-builder/agents/${encodeURIComponent(slug)}/model`

export const agentModelApi = {
  get: async (slug: string): Promise<AgentModelView> =>
    (await axiosV6.get<AgentModelView>(path(slug))).data,

  /** `null` puts the agent back on the default. */
  set: async (slug: string, modelId: null | string): Promise<AgentModelView> =>
    (await axiosV6.put<AgentModelView>(path(slug), { model_id: modelId })).data,
}
