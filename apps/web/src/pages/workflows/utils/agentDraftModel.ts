import type {
  AgentDraftContent,
  AgentTextItem,
  AgentTextMode,
} from '@/api/v6/agentDraft'

/** Rough size the model will read: about four characters per token. */
export const estimateTokens = (text: string) => Math.ceil(text.length / 4)

export const NOTE_LIMIT = 1000
/** Above this the instruction crowds the model's attention. */
export const INSTRUCTION_WARN_TOKENS = 3000
/** Above this one skill or rule is worth splitting. */
export const ITEM_WARN_TOKENS = 1500

export const MODE_LABELS: Record<AgentTextMode, string> = {
  always: 'Always',
  example: 'Example',
  on_demand: 'On demand',
}

export const slugify = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)

/** A name nobody else in the list uses: `base`, `base-2`, `base-3`... */
export const uniqueId = (base: string, taken: string[]) => {
  const root = slugify(base) || 'item'
  if (!taken.includes(root)) return root
  let n = 2
  while (taken.includes(`${root}-${n}`)) n += 1
  return `${root}-${n}`
}

export const newItem = (
  list: AgentTextItem[],
  fallback: string,
): AgentTextItem => {
  const id = uniqueId(
    fallback,
    list.map((i) => i.id),
  )
  return {
    body: '',
    description: '',
    enabled: true,
    id,
    mode: 'always',
    name: id,
  }
}

export const duplicateItem = (
  list: AgentTextItem[],
  index: number,
): AgentTextItem[] => {
  const src = list[index]
  if (!src) return list
  const id = uniqueId(
    `${src.id}-copy`,
    list.map((i) => i.id),
  )
  const copy = { ...src, id, name: id }
  return [...list.slice(0, index + 1), copy, ...list.slice(index + 1)]
}

export const moveItem = <T>(list: T[], from: number, to: number): T[] => {
  if (to < 0 || to >= list.length || from === to) return list
  const next = [...list]
  const [moved] = next.splice(from, 1)
  next.splice(to, 0, moved)
  return next
}

export const itemTokens = (item: AgentTextItem) => estimateTokens(item.body)

export const itemWarning = (item: AgentTextItem): 'empty' | 'large' | null => {
  if (!item.body.trim()) return 'empty'
  return itemTokens(item) > ITEM_WARN_TOKENS ? 'large' : null
}

/**
 * Plain-language problems that would stop a save. Names are what the agent
 * sees, so they must be filled in and different.
 */
export const draftProblems = (content: AgentDraftContent): string[] => {
  const problems: string[] = []
  const check = (label: string, list: AgentTextItem[]) => {
    const seen = new Set<string>()
    list.forEach((item, index) => {
      const name = item.name.trim()
      if (!name) problems.push(`${label} ${index + 1} has no name.`)
      else if (seen.has(name.toLowerCase()))
        problems.push(`Two ${label.toLowerCase()}s are called "${name}".`)
      seen.add(name.toLowerCase())
      if (name && !item.body.trim())
        problems.push(`${label} "${name}" has no text.`)
    })
  }
  check('Skill', content.skills)
  check('Rule', content.rules)
  return problems
}

export const contentKey = (c: AgentDraftContent) =>
  JSON.stringify({
    i: c.instructions,
    r: c.rules,
    s: c.skills,
  })

export const isDirty = (a: AgentDraftContent, b: AgentDraftContent) =>
  contentKey(a) !== contentKey(b)

/** Which skills and rules differ between two versions, for the versions view. */
export const changedParts = (
  from: AgentDraftContent,
  to: AgentDraftContent,
): string[] => {
  const parts: string[] = []
  if (from.instructions !== to.instructions) parts.push('Instruction')
  const diffList = (label: string, a: AgentTextItem[], b: AgentTextItem[]) => {
    const byId = new Map(a.map((i) => [i.id, i]))
    const ids = new Set(b.map((i) => i.id))
    b.forEach((i) => {
      const old = byId.get(i.id)
      if (!old) parts.push(`${label} added: ${i.name}`)
      else if (JSON.stringify(old) !== JSON.stringify(i))
        parts.push(`${label} changed: ${i.name}`)
    })
    a.forEach((i) => {
      if (!ids.has(i.id)) parts.push(`${label} removed: ${i.name}`)
    })
  }
  diffList('Skill', from.skills, to.skills)
  diffList('Rule', from.rules, to.rules)
  return parts
}

export interface DiffLine {
  kind: 'add' | 'remove' | 'same'
  text: string
}

/** Line diff by longest common subsequence; fine for instruction-sized text. */
export const diffLines = (before: string, after: string): DiffLine[] => {
  const a = before.split('\n')
  const b = after.split('\n')
  const m = a.length
  const n = b.length
  const lcs: number[][] = Array.from({ length: m + 1 }, () =>
    new Array<number>(n + 1).fill(0),
  )
  for (let i = m - 1; i >= 0; i -= 1)
    for (let j = n - 1; j >= 0; j -= 1)
      lcs[i][j] =
        a[i] === b[j]
          ? lcs[i + 1][j + 1] + 1
          : Math.max(lcs[i + 1][j], lcs[i][j + 1])
  const out: DiffLine[] = []
  let i = 0
  let j = 0
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      out.push({ kind: 'same', text: a[i] })
      i += 1
      j += 1
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
      out.push({ kind: 'remove', text: a[i] })
      i += 1
    } else {
      out.push({ kind: 'add', text: b[j] })
      j += 1
    }
  }
  while (i < m) out.push({ kind: 'remove', text: a[i++] })
  while (j < n) out.push({ kind: 'add', text: b[j++] })
  return out
}

const stripQuotes = (v: string) => v.trim().replace(/^(['"])(.*)\1$/, '$2')

/** Minimal front matter reader: `key: value` lines between `---` fences. */
const splitFrontMatter = (text: string) => {
  const clean = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
  const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(clean)
  if (!m) return { body: clean.trim(), meta: {} as Record<string, string> }
  const meta: Record<string, string> = {}
  m[1].split('\n').forEach((line) => {
    const kv = /^([A-Za-z_-]+)\s*:\s*(.*)$/.exec(line)
    if (kv) meta[kv[1].toLowerCase()] = stripQuotes(kv[2])
  })
  return { body: m[2].trim(), meta }
}

/**
 * Reads one markdown file as a skill or rule. Understands SKILL.md style
 * (`name`, `description`) and Cursor `.mdc` rules (`description`, `alwaysApply`).
 */
export const parseMarkdownItem = (
  fileName: string,
  text: string,
  taken: string[],
): AgentTextItem => {
  const { body, meta } = splitFrontMatter(text)
  const base = fileName.replace(/\.(mdc|md|markdown|txt)$/i, '')
  const heading = /^#\s+(.+)$/m.exec(body)?.[1]
  const name =
    slugify(meta.name || base) || slugify(heading || '') || 'imported'
  const id = uniqueId(name, taken)
  let itemMode: AgentTextMode = 'always'
  if (meta.alwaysapply === 'false' || meta.mode === 'on_demand')
    itemMode = 'on_demand'
  else if (meta.mode === 'example') itemMode = 'example'
  return {
    body,
    description: meta.description || '',
    enabled: true,
    id,
    mode: itemMode,
    name: id,
  }
}
