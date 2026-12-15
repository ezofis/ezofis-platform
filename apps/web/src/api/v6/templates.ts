import authUserStore from '@/stores/authUserStore'
import { axiosV6 } from '../axios'
import { createAgent } from './agentLifecycle'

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

/** Makes an editable copy and returns its id (an agent's id is its slug). */
export const createFromTemplate = async (
  template: SystemTemplate,
  name?: string,
): Promise<string> => {
  if (template.module === 'agents') {
    const created = await createAgent({
      accepts: 'both',
      name: name || `${template.title} (My Copy)`,
      purpose: template.description,
    })
    return created.slug
  }
  const { data } = await axiosV6.post<{ id: string }>(
    `/templates/${template.module}/${encodeURIComponent(template.id)}/use`,
    name ? { name } : undefined,
    { headers: tenantHeaders() },
  )
  return data.id
}
