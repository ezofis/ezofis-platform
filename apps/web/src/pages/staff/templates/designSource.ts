import type { TemplateModule } from '@/api/v6/templates'
import { axiosV6 } from '@/api/axios'
import formApi from '@/api/form/form'
import {
  deleteAgent,
  exportAgentDefinition,
  getAgentsOverview,
} from '@/api/v6/agentLifecycle'
import {
  deleteDataTable,
  getDataTable,
  listDataTables,
} from '@/api/v6/dataTables'
import workflowsApiV6 from '@/api/v6/workflows'

export type DesignItem = { id: string; name: string }

/** Modules whose design can be taken from an item that already exists. */
export const PICKABLE: TemplateModule[] = [
  'workflows',
  'agents',
  'folders',
  'forms',
  'tables',
]

const asList = (v: unknown): Record<string, unknown>[] => {
  if (Array.isArray(v)) return v as Record<string, unknown>[]
  const r = (v ?? {}) as Record<string, unknown>
  for (const k of ['items', 'data', 'value'])
    if (Array.isArray(r[k])) return r[k] as Record<string, unknown>[]
  return []
}

/** The items a design can be taken from, as `{ id, name }`. */
export const listDesignItems = async (
  module: TemplateModule,
): Promise<DesignItem[]> => {
  switch (module) {
    case 'agents':
      return (await getAgentsOverview()).map((a) => ({
        id: a.slug,
        name: a.name,
      }))
    case 'folders': {
      const { data } = await axiosV6.get('/repositories')
      return asList(data).map((r) => ({
        id: String(r.id),
        name: String(r.name ?? r.id),
      }))
    }
    case 'forms': {
      const res = await formApi.getForms({
        currentPage: 1,
        itemsPerPage: 1000,
        mode: 'BROWSE',
        sortBy: { criteria: 'name', order: 'ASC' },
      })
      const body = res?.data
      const groups = asList(body?.data ?? body)
      const rows = groups.flatMap((g) =>
        Array.isArray(g.value) ? (g.value as Record<string, unknown>[]) : [g],
      )
      return rows.map((r) => ({
        id: String(r.id ?? r.formId ?? ''),
        name: String(r.name ?? r.formName ?? r.id),
      }))
    }
    case 'workflows': {
      const { data, error } = await workflowsApiV6.getWorkflows()
      if (error || !data) throw new Error(error || 'error fetching workflows')
      return (data.items ?? []).map((w) => ({ id: w.id, name: w.name }))
    }
    case 'tables':
      return ((await listDataTables()) ?? []).map((x) => ({
        id: x.id,
        name: x.name,
      }))
    default:
      return []
  }
}

/** Where each module's own builder starts, opened in this tab. */
export const BUILD_ROUTE: Record<
  'agents' | 'folders' | 'forms' | 'tables',
  { search?: Record<string, string>; to: string }
> = {
  agents: { to: '/agents/new' },
  folders: {
    search: { builder: 'manual', page: 'folder-configuration' },
    to: '/settings',
  },
  forms: { to: '/form-builder' },
  tables: { to: '/tables' },
}

/** Removes the item that was only built to make a template (folders go to the Trash). */
export const deleteDesignItem = async (module: TemplateModule, id: string) => {
  switch (module) {
    case 'agents':
      return deleteAgent(id)
    case 'folders':
      await axiosV6.delete(`/repositories/${id}`)
      return
    case 'forms':
      await formApi.deleteForm(id)
      return
    case 'tables':
      await deleteDataTable(id)
      return
    default:
      return
  }
}

/** Reads an item's design as JSON, to show on the editor page. Nothing is stored here. */
export const readDesignJson = async (
  module: TemplateModule,
  itemId: string,
): Promise<unknown> => {
  switch (module) {
    case 'forms':
    case 'workflows': {
      const { data } = await axiosV6.get<{ json: unknown }>(
        `/admin/templates/${module}/item-json/${encodeURIComponent(itemId)}`,
      )
      return data.json
    }
    case 'tables': {
      const table = await getDataTable(itemId)
      return { columns: table.columns }
    }
    case 'folders': {
      const { data } = await axiosV6.get(`/repositories/${itemId}`)
      return { fields: (data as { fields?: unknown[] }).fields ?? [] }
    }
    case 'agents': {
      const { content } = await exportAgentDefinition(itemId, 'json')
      return JSON.parse(content)
    }
    default:
      throw new Error('This module has no design to read.')
  }
}

const agentSlugsIn = (node: unknown, found = new Set<string>()) => {
  if (Array.isArray(node)) node.forEach((x) => agentSlugsIn(x, found))
  else if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) {
      if (k === 'agentSlug' && typeof v === 'string' && v) found.add(v)
      else agentSlugsIn(v, found)
    }
  }
  return found
}

/**
 * What a workflow uses besides its own steps, read so every customer's copy can get its own: the form and the folder it starts from and
 * the agents its steps run. Whatever cannot be read is left out and the copy goes without it.
 */
export const readStartLinks = async (
  workflowJson: unknown,
): Promise<
  | undefined
  | { agents?: Record<string, unknown>; folder?: unknown; form?: unknown }
> => {
  const start = (
    workflowJson as {
      settings?: {
        general?: {
          initiateUsing?: { formId?: unknown; repositoryId?: unknown }
        }
      }
    }
  )?.settings?.general?.initiateUsing
  const formId = start?.formId ? String(start.formId) : ''
  const repositoryId = start?.repositoryId ? String(start.repositoryId) : ''
  const slugs = [...agentSlugsIn(workflowJson)]
  if (!formId && !repositoryId && slugs.length === 0) return undefined
  const [form, folder, found] = await Promise.all([
    formId ? readDesignJson('forms', formId).catch(() => undefined) : undefined,
    repositoryId
      ? readDesignJson('folders', repositoryId).catch(() => undefined)
      : undefined,
    Promise.all(
      slugs.map(
        async (slug) =>
          [
            slug,
            await readDesignJson('agents', slug).catch(() => undefined),
          ] as const,
      ),
    ),
  ])
  const agents = Object.fromEntries(found.filter(([, d]) => d !== undefined))
  return {
    agents: Object.keys(agents).length ? agents : undefined,
    folder,
    form,
  }
}
