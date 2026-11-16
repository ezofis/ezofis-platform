import type { AttachmentItem } from '@/pages/requests/hooks/useAttachments'

/**
 * Versions of an edited attachment. Saving an edited file adds the next
 * version as its own attachment (INV-1.docx, INV-1_v2.docx, INV-1_v3.docx), so
 * the list shows every version. Files are grouped by folder + name without the
 * "_vN" suffix (the repository's own versioning rule).
 */
export interface AttachmentVersionInfo {
  /** True for the newest version of a document that has more than one. */
  isLatest: boolean
  /** How many versions of this document are attached. */
  total: number
  version: number
}

const VERSION_SUFFIX = /_v(\d+)$/i

const splitName = (name: string) => {
  const trimmed = name.trim()
  const dot = trimmed.lastIndexOf('.')
  const stem = dot > 0 ? trimmed.slice(0, dot) : trimmed
  const ext = dot > 0 ? trimmed.slice(dot).toLowerCase() : ''
  const match = VERSION_SUFFIX.exec(stem)
  return {
    base: (match ? stem.slice(0, match.index) : stem).toLowerCase() + ext,
    version: match ? Number(match[1]) : 1,
  }
}

const keyOf = (file: AttachmentItem) =>
  String(file.id ?? file.itemId ?? file.fileId ?? '')

const timeOf = (file: AttachmentItem) => {
  const t = Date.parse(String(file.createdAt || file.createdAtUtc || ''))
  return Number.isNaN(t) ? 0 : t
}

/** Version info per attachment key (id); only documents with 2+ versions get an entry. */
export const getAttachmentVersions = (
  files: AttachmentItem[],
): Map<string, AttachmentVersionInfo> => {
  const groups = new Map<string, { file: AttachmentItem; version: number }[]>()
  for (const file of files) {
    const name = String(file.name || file.fileName || '')
    if (!name) continue
    const { base, version } = splitName(name)
    const group = `${String(file.repositoryId ?? '')}|${base}`
    const list = groups.get(group) ?? []
    list.push({ file, version })
    groups.set(group, list)
  }

  const result = new Map<string, AttachmentVersionInfo>()
  for (const list of groups.values()) {
    if (list.length < 2) continue
    const latest = [...list].sort(
      (a, b) => b.version - a.version || timeOf(b.file) - timeOf(a.file),
    )[0]
    for (const entry of list) {
      result.set(keyOf(entry.file), {
        isLatest: entry === latest,
        total: list.length,
        version: entry.version,
      })
    }
  }
  return result
}
