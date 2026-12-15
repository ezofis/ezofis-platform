import { api } from './client'

/** A repository the signed-in user can see (`GET /api/repositories`). */
export interface RepositorySummary {
  id: string
  name: string
  description: string | null
  fileCount: number
}

/** One field of a repository (`GET /api/repositories/{id}`). */
export interface RepositoryField {
  id: string
  name: string
  sqlColumnName: string
  dataType: string | null
  level: number
  isMandatory: boolean
  includeInFolderStructure: boolean
  optionsJson: string | null
  orderId: number | null
  isReadOnly: boolean
}

export interface RepositoryDetail {
  id: string
  name: string
  fields: RepositoryField[]
}

export async function getRepository(id: string): Promise<RepositoryDetail> {
  const { data } = await api.get(`/repositories/${id}`)
  return { id: data?.id ?? id, name: data?.name ?? '', fields: Array.isArray(data?.fields) ? data.fields : [] }
}

export async function listRepositories(): Promise<RepositorySummary[]> {
  const { data } = await api.get<RepositorySummary[]>('/repositories')
  return (Array.isArray(data) ? data : []).sort((a, b) => a.name.localeCompare(b.name))
}

/* ---------- folder tree (folders are made from the folder-structure fields) ---------- */

export interface BrowseStructure {
  /** Folder levels: the folder-structure fields, top first. */
  folderFields: { level: number; name: string; sqlColumnName: string }[]
  /** The first browse path (field order) and its id. */
  pathId: string
  order: string[]
}

export async function getBrowseStructure(repositoryId: string): Promise<BrowseStructure> {
  const { data } = await api.get(`/repositories/${repositoryId}/browse/structure`)
  const folderFields = (Array.isArray(data?.folderFields) ? data.folderFields : []) as BrowseStructure['folderFields']
  const path = Array.isArray(data?.browsePaths) ? data.browsePaths[0] : null
  const order: string[] = Array.isArray(path?.fieldOrder)
    ? path.fieldOrder
    : [...folderFields].sort((a, b) => a.level - b.level).map((f) => f.sqlColumnName)
  return { folderFields, pathId: String(path?.id ?? ''), order }
}

export interface FolderLevel {
  /** The folder field this level lists (column name). */
  column: string
  isLeafLevel: boolean
  folders: { name: string; count: number }[]
}

/** One level of folders under `parent` (column → folder name), `GET …/browse/children`. */
export async function getFolderLevel(repositoryId: string, structure: BrowseStructure, parent: Record<string, string>): Promise<FolderLevel> {
  const { data } = await api.get(`/repositories/${repositoryId}/browse/children`, {
    params: { pathId: structure.pathId || undefined, parentFilters: JSON.stringify(parent), page: 1, pageSize: 200 },
  })
  const groups = (Array.isArray(data?.groups?.data) ? data.groups.data : []) as { name?: string; itemCount?: number }[]
  return {
    column: String(data?.groupField ?? structure.order[Object.keys(parent).length] ?? ''),
    isLeafLevel: Boolean(data?.isLeafLevel),
    folders: groups.filter((g) => g.name).map((g) => ({ name: String(g.name), count: Number(g.itemCount ?? 0) })),
  }
}

/** The form values a chosen folder stands for: folder-structure field name → folder name, top first. */
export function folderToValues(structure: BrowseStructure, path: string[]): Record<string, string> {
  const out: Record<string, string> = {}
  path.forEach((folder, i) => {
    const column = structure.order[i]
    const field = structure.folderFields.find((f) => f.sqlColumnName.toLowerCase() === (column ?? '').toLowerCase())
    if (field && folder) out[field.name] = folder
  })
  return out
}

/** The folder path the form's values point at ("Accounts Payable › Velotics Inc. › Invoice"), or '' if none set. */
export function valuesToFolderPath(structure: BrowseStructure, values: Record<string, string>): string[] {
  const path: string[] = []
  for (const column of structure.order) {
    const field = structure.folderFields.find((f) => f.sqlColumnName.toLowerCase() === column.toLowerCase())
    const v = field ? (values[field.name] ?? '').trim() : ''
    if (!v) break
    path.push(v)
  }
  return path
}

/** The form's folder-field values (field name → value), i.e. the folder a file is saved in. */
export function folderFieldValues(structure: BrowseStructure | null, values: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const f of structure?.folderFields ?? []) if (values[f.name]) out[f.name] = values[f.name]!
  return out
}
