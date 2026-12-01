import { axiosV6 } from '../axios'

/** One master form an agent reads with `find_record` (its `records` entry). */
export interface AgentMaster {
  description: string
  form: null | string
  formId: null | string
  name: string
  /** A master each workflow may choose (no form of its own); unchosen = that part of the agent's work is off. */
  optional: boolean
}

/** The agent's masters (`GET agents/{slug}/draft/sections/records`); empty when it reads none. */
export const fetchAgentMasters = async (
  slug: string,
): Promise<AgentMaster[]> => {
  const { data } = await axiosV6.get<{ value?: unknown }>(
    `/agent-builder/agents/${encodeURIComponent(slug)}/draft/sections/records`,
  )
  return normalizeMasters(data?.value)
}

export const normalizeMasters = (raw: unknown): AgentMaster[] =>
  (Array.isArray(raw) ? raw : [])
    .filter((r): r is Record<string, unknown> => !!r && typeof r === 'object')
    .filter((r) => typeof r.name === 'string' && r.name !== '')
    .map((r) => ({
      description: typeof r.description === 'string' ? r.description : '',
      form: typeof r.form === 'string' ? r.form : null,
      formId: typeof r.form_id === 'string' ? r.form_id : null,
      name: String(r.name),
      optional: r.optional === true,
    }))
