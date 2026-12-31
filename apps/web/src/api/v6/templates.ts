import authUserStore from '@/stores/authUserStore'
import { axiosV6 } from '../axios'
import { agentBuilderApi } from './agentBuilder'
import { createAgent, importAgent } from './agentLifecycle'
import { publishAgentVersion } from './agentReadiness'

export type SystemTemplate = {
  badge?: null | string
  category: string
  description: string
  icon: string
  id: string
  module: TemplateModule
  /** One-line flow, folder structure or column list. */
  strip?: null | string
  tags: string[]
  title: string
}

/**
 * System templates: GET /templates/{module} and POST /templates/{module}/{id}/use
 * (both need the caller's create permission for the module; 403 otherwise).
 * Agents are copied with the Agent Builder's own create call, which checks the same permission.
 */
export type TemplateModule =
  'agents' | 'folders' | 'forms' | 'tables' | 'workflows'

const tenantHeaders = () => ({
  'X-Tenant-Id': authUserStore.getState().session?.tenantId || '',
})

export const listSystemTemplates = async (
  module: TemplateModule,
): Promise<SystemTemplate[]> => {
  const { data } = await axiosV6.get<SystemTemplate[]>(`/templates/${module}`, {
    headers: tenantHeaders(),
  })
  return Array.isArray(data) ? data : []
}

export type TemplatePlan = {
  /** A design is saved with the template; without one the copy is empty. */
  hasDesign: boolean
  items: TemplatePlanItem[]
}

export type TemplatePlanItem = {
  key: string
  kind: 'agent' | 'folder' | 'form' | 'table' | 'workflow'
  name: string
}

/** What using the template will create, read from its saved design: the item itself, then the agents, form and folder it brings. */
export const getTemplatePlan = async (
  template: SystemTemplate,
): Promise<TemplatePlan> => {
  const { data } = await axiosV6.get<Partial<TemplatePlan>>(
    `/templates/${template.module}/${encodeURIComponent(template.id)}/plan`,
    { headers: tenantHeaders() },
  )
  return { hasDesign: data?.hasDesign === true, items: data?.items ?? [] }
}

/** One real step of making a copy, reported while it runs. */
export type BuildStep = {
  id: string
  kind: 'agent-copy' | 'agent-publish' | 'main'
  /** What the step works on: an agent's name, or the copy's name for the main step. */
  name: string
  /** Why a step did not finish its job (an agent left as a draft). */
  note?: string
  seconds?: number
  state: 'done' | 'run' | 'skipped' | 'todo'
}

/**
 * Makes an editable copy and returns its id (an agent's id is its slug).
 * `names` renames what comes with it: "form", "folder" and "agent:<slug>".
 * `onSteps` gets the real steps (an agent is copied, then published, then the workflow is made) each time one changes.
 */
export const createFromTemplate = async (
  template: SystemTemplate,
  name?: string,
  names?: Record<string, string>,
  onSteps?: (steps: BuildStep[]) => void,
): Promise<string> => {
  const copyName = name || `${template.title} (My Copy)`
  let steps: BuildStep[] = [
    { id: 'main', kind: 'main', name: copyName, state: 'todo' },
  ]
  const report = () => onSteps?.(steps.map((x) => ({ ...x })))
  const mark = (id: string, patch: Partial<BuildStep>) => {
    steps = steps.map((x) => (x.id === id ? { ...x, ...patch } : x))
    report()
  }
  const timed = async <T>(id: string, work: () => Promise<T>): Promise<T> => {
    const t0 = Date.now()
    mark(id, { state: 'run' })
    const out = await work()
    mark(id, { seconds: (Date.now() - t0) / 1000, state: 'done' })
    return out
  }
  report()

  if (template.module === 'agents') {
    const design = await getAgentTemplateDesign(template.id)
    return timed('main', async () => {
      if (design) return importAgentCopy(design, copyName)
      const created = await createAgent({
        accepts: 'both',
        name: copyName,
        purpose: template.description,
      })
      return created.slug
    })
  }
  // A workflow's agents are imported first, as copies named after the workflow, and the workflow's steps are pointed at them.
  let agents: Record<string, string> | undefined
  if (template.module === 'workflows') {
    const saved = await getWorkflowTemplateAgents(template.id)
    if (saved.length) {
      steps = [
        ...saved.flatMap((a) => {
          const label = String(a.definition.name || a.slug)
          return [
            {
              id: `copy:${a.slug}`,
              kind: 'agent-copy' as const,
              name:
                names?.[`agent:${a.slug}`]?.trim() || `${copyName} - ${label}`,
              state: 'todo' as const,
            },
            {
              id: `publish:${a.slug}`,
              kind: 'agent-publish' as const,
              name:
                names?.[`agent:${a.slug}`]?.trim() || `${copyName} - ${label}`,
              state: 'todo' as const,
            },
          ]
        }),
        ...steps,
      ]
      report()
      agents = {}
      for (const a of saved) {
        const wanted =
          steps.find((x) => x.id === `copy:${a.slug}`)?.name ?? a.slug
        const slug = await timed(`copy:${a.slug}`, () =>
          importAgentCopy(a.definition, wanted),
        )
        agents[a.slug] = slug
        const t0 = Date.now()
        mark(`publish:${a.slug}`, { state: 'run' })
        const problem = await publishCopy(slug)
        mark(`publish:${a.slug}`, {
          note: problem ?? undefined,
          seconds: (Date.now() - t0) / 1000,
          state: problem ? 'skipped' : 'done',
        })
      }
    }
  }
  const { data } = await timed('main', () =>
    axiosV6.post<{ id: string; note?: string }>(
      `/templates/${template.module}/${encodeURIComponent(template.id)}/use`,
      name || agents || names
        ? {
            agents,
            name,
            names: names
              ? Object.fromEntries(
                  Object.entries(names).filter(
                    ([k]) => !k.startsWith('agent:'),
                  ),
                )
              : undefined,
          }
        : undefined,
      { headers: tenantHeaders() },
    ),
  )
  // The server says what the user still has to do (for example connect their own lookup connection); the building dialog shows it.
  if (data.note) mark('main', { note: data.note })
  return data.id
}

/**
 * Publishes the copy's draft so the workflow's agent step can pick it from the list of published agents. If the publish gate
 * refuses (for example it asks for an evaluation first) the copy stays a draft and the step still points at it.
 */
const publishCopy = async (slug: string): Promise<null | string> => {
  try {
    const versions = await agentBuilderApi.listVersions(slug)
    const draft = versions
      .filter((v) => v.state !== 'published')
      .sort((a, b) => b.number - a.number)[0]
    if (draft) await publishAgentVersion(draft.id)
    return null
  } catch (e) {
    const data = (e as { response?: { data?: { error?: string } } })?.response
      ?.data
    return data?.error ?? 'It could not be published.'
  }
}

/** Imports an agent definition as a new agent named "wanted" (a number is added when the name is taken) and returns its slug. */
const importAgentCopy = async (
  design: Record<string, unknown>,
  wanted: string,
): Promise<string> => {
  for (let n = 1; n <= 6; n++) {
    const label = n === 1 ? wanted : `${wanted} ${n}`
    const slug =
      label
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 60)
        .replace(/-+$/g, '') || 'agent'
    try {
      const created = await importAgent(
        JSON.stringify({ ...design, agent: slug, name: label }),
      )
      return created.slug
    } catch (e) {
      const status = (e as { response?: { status?: number } })?.response?.status
      if (status !== 409 || n === 6) throw e
    }
  }
  throw new Error('The agent could not be copied.')
}

/** The agents a workflow template's steps run, as saved with the template. */
const getWorkflowTemplateAgents = async (
  id: string,
): Promise<{ definition: Record<string, unknown>; slug: string }[]> => {
  try {
    const { data } = await axiosV6.get<{
      agents: { definition: unknown; slug: string }[]
    }>(`/templates/workflows/${encodeURIComponent(id)}/agents`, {
      headers: tenantHeaders(),
    })
    return (data?.agents ?? []).flatMap((a) => {
      const d =
        typeof a.definition === 'string'
          ? JSON.parse(a.definition)
          : a.definition
      return d && typeof d === 'object'
        ? [{ definition: d as Record<string, unknown>, slug: a.slug }]
        : []
    })
  } catch {
    return []
  }
}

/** The agent definition a template was made from, or null when the template is card only. */
const getAgentTemplateDesign = async (
  id: string,
): Promise<null | Record<string, unknown>> => {
  try {
    const { data } = await axiosV6.get<{ definition: unknown }>(
      `/templates/agents/${encodeURIComponent(id)}/definition`,
      { headers: tenantHeaders() },
    )
    const d = data?.definition
    const obj = typeof d === 'string' ? JSON.parse(d) : d
    return obj && typeof obj === 'object'
      ? (obj as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

/** Staff console › Templates (EZOFIS staff only): `api/admin/templates`. */
export type StaffTemplate = {
  badge?: null | string
  category: string
  description: string
  hasDesign: boolean
  icon: string
  isActive: boolean
  key: string
  module: TemplateModule
  sortOrder: number
  strip?: null | string
  tags: string[]
  title: string
}

export type StaffTemplateInput = {
  badge?: string
  category: string
  description: string
  icon?: string
  isActive?: boolean
  sortOrder?: number
  strip?: string
  tags?: string[]
  title: string
}

export const listStaffTemplates = async (module?: TemplateModule) => {
  const { data } = await axiosV6.get<StaffTemplate[]>('/admin/templates', {
    params: module ? { module } : undefined,
  })
  return data
}

export const saveStaffTemplate = async (
  module: TemplateModule,
  key: string,
  input: StaffTemplateInput,
) => {
  const { data } = await axiosV6.put<StaffTemplate>(
    `/admin/templates/${module}/${encodeURIComponent(key)}`,
    input,
  )
  return data
}

/** Stores a design the web app read from the module's own API (a table's columns, a folder's fields, an agent's definition). */
export const saveStaffTemplateDefinition = async (
  module: TemplateModule,
  key: string,
  design: { json: unknown; linked?: unknown; sourceId: string },
) => {
  const { data } = await axiosV6.put<StaffTemplate>(
    `/admin/templates/${module}/${encodeURIComponent(key)}/definition`,
    design,
  )
  return data
}

/** The design saved with a template, or null when it has none. */
export const getStaffTemplateDefinition = async (
  module: TemplateModule,
  key: string,
): Promise<null | { json: unknown; sourceId: string }> => {
  try {
    const { data } = await axiosV6.get<{ json: unknown; sourceId: string }>(
      `/admin/templates/${module}/${encodeURIComponent(key)}/definition`,
    )
    return data
  } catch {
    return null
  }
}

/** Takes the saved design off a template: customers get an empty copy again. */
export const clearStaffTemplateDefinition = async (
  module: TemplateModule,
  key: string,
) => {
  const { data } = await axiosV6.delete<StaffTemplate>(
    `/admin/templates/${module}/${encodeURIComponent(key)}/definition`,
  )
  return data
}

/** Stores the design of an item built in the real builder as the template's design (workflows and forms). */
export const captureStaffTemplate = async (
  module: TemplateModule,
  key: string,
  itemId: string,
) => {
  const { data } = await axiosV6.post<StaffTemplate>(
    `/admin/templates/${module}/${encodeURIComponent(key)}/capture`,
    { itemId },
  )
  return data
}

export const deleteStaffTemplate = async (
  module: TemplateModule,
  key: string,
) => {
  await axiosV6.delete(`/admin/templates/${module}/${encodeURIComponent(key)}`)
}
