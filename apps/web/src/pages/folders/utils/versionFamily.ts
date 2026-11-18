import type { RepositoryItemVersionDto } from '@/api/v6/folder/versions'

/**
 * Version families: invoice.pdf, invoice_v2.pdf, invoice_v3.pdf … in one folder.
 * Uploading a file whose name already exists stores it as `name_vN.ext` with
 * `file_version = N` (API: RepositoryItemVersionResolver), and the API's
 * /items/{id}/versions endpoint returns the family from that. The name-based
 * helpers here are only the fallback when that endpoint is not available.
 */

export type DocumentVersion = {
  createdAtUtc: null | string
  createdBy: null | string
  fileName: string
  fileSize: null | number
  fileType: null | string
  id: string
  /** Position in the family, oldest = 1 (used for the V1..Vn badge). */
  index: number
  /** V-label shown to the user (the stored version number when they are unique). */
  label: string
  repositoryId: string
  status: 'latest' | 'original' | 'previous'
  totalPages: null | number
  versionNumber: number
}

export type VersionFamily = {
  baseFileName: string
  /** `api` = from the stored version metadata, `fileName` = matched by name only. */
  source: 'api' | 'fileName'
  /** Oldest first. */
  versions: DocumentVersion[]
}

const VERSION_SUFFIX = /_v(\d+)$/i

const splitExtension = (fileName: string) => {
  const name = String(fileName || '').trim()
  const dot = name.lastIndexOf('.')
  if (dot <= 0) return { ext: '', stem: name }
  return { ext: name.slice(dot), stem: name.slice(0, dot) }
}

/** `invoice_v3.pdf` → `invoice.pdf` (same rule as the API's GetBaseFileName). */
export const getBaseFileName = (fileName: string) => {
  const { ext, stem } = splitExtension(fileName)
  return `${stem.replace(VERSION_SUFFIX, '')}${ext}`
}

/** Version number from the `_vN` suffix; 1 for the original name. */
export const getVersionFromFileName = (fileName: string) => {
  const { stem } = splitExtension(fileName)
  const match = VERSION_SUFFIX.exec(stem)
  const value = match ? Number(match[1]) : 1
  return Number.isFinite(value) && value > 0 ? value : 1
}

const timeOf = (value: null | string | undefined) => {
  const time = value ? Date.parse(value) : Number.NaN
  return Number.isFinite(time) ? time : 0
}

/** Sort oldest first and give each version its label and status. */
export const buildVersionFamily = (
  rows: Array<Omit<DocumentVersion, 'index' | 'label' | 'status'>>,
  baseFileName: string,
  source: VersionFamily['source'],
): VersionFamily => {
  const sorted = [...rows].sort(
    (a, b) =>
      a.versionNumber - b.versionNumber ||
      timeOf(a.createdAtUtc) - timeOf(b.createdAtUtc) ||
      a.fileName.localeCompare(b.fileName),
  )
  const numbers = sorted.map((row) => row.versionNumber)
  // Two files with the same stored number (e.g. an old re-upload): number them in order instead.
  const uniqueNumbers = new Set(numbers).size === numbers.length
  const versions = sorted.map((row, position) => ({
    ...row,
    index: position + 1,
    label: `V${uniqueNumbers ? row.versionNumber : position + 1}`,
    status:
      position === sorted.length - 1
        ? ('latest' as const)
        : position === 0
          ? ('original' as const)
          : ('previous' as const),
  }))
  return { baseFileName, source, versions }
}

export const familyFromApi = (
  baseFileName: string,
  rows: RepositoryItemVersionDto[],
): VersionFamily =>
  buildVersionFamily(
    rows
      .filter((row) => row.id)
      .map((row) => ({
        createdAtUtc: row.createdAtUtc ?? null,
        createdBy: row.createdBy ?? null,
        fileName: row.fileName,
        fileSize: row.fileSize ?? null,
        fileType: row.fileType ?? null,
        id: row.id,
        repositoryId: row.repositoryId,
        totalPages: row.totalPages ?? null,
        versionNumber: row.versionNumber,
      })),
    baseFileName,
    'api',
  )

/** Fallback: the opened file's siblings in the folder listing, matched by name. */
export const familyFromFileNames = (
  opened: { fileName: string; id: string; repositoryId: string },
  siblings: Array<{
    createdAtUtc?: null | string
    createdBy?: null | string
    fileName?: null | string
    fileSize?: null | number
    fileType?: null | string
    id?: null | string
    repositoryId?: null | string
  }>,
): VersionFamily => {
  const base = getBaseFileName(opened.fileName).toLowerCase()
  const seen = new Set<string>()
  const rows: Array<Omit<DocumentVersion, 'index' | 'label' | 'status'>> = []
  for (const sibling of [
    { fileName: opened.fileName, id: opened.id },
    ...siblings,
  ]) {
    const id = String(sibling.id || '').trim()
    const fileName = String(sibling.fileName || '').trim()
    if (!id || !fileName || seen.has(id)) continue
    if (getBaseFileName(fileName).toLowerCase() !== base) continue
    seen.add(id)
    const full = siblings.find((row) => String(row.id || '') === id)
    rows.push({
      createdAtUtc: full?.createdAtUtc ?? null,
      createdBy: full?.createdBy ?? null,
      fileName,
      fileSize: typeof full?.fileSize === 'number' ? full.fileSize : null,
      fileType: full?.fileType ?? null,
      id,
      repositoryId: String(full?.repositoryId || opened.repositoryId),
      totalPages: null,
      versionNumber: getVersionFromFileName(fileName),
    })
  }
  return buildVersionFamily(rows, getBaseFileName(opened.fileName), 'fileName')
}

/** Earlier version first, by family position. */
export const orderVersionPair = (
  family: VersionFamily,
  firstId: string,
  secondId: string,
): [string, string] => {
  const indexOf = (id: string) =>
    family.versions.find((version) => version.id === id)?.index ?? 0
  return indexOf(firstId) <= indexOf(secondId)
    ? [firstId, secondId]
    : [secondId, firstId]
}
