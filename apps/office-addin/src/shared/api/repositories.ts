import { api } from './client'

/** A repository the signed-in user can see (`GET /api/repositories`). */
export interface RepositorySummary {
  id: string
  name: string
  description: string | null
  fileCount: number
}

export async function listRepositories(): Promise<RepositorySummary[]> {
  const { data } = await api.get<RepositorySummary[]>('/repositories')
  return (Array.isArray(data) ? data : []).sort((a, b) => a.name.localeCompare(b.name))
}
