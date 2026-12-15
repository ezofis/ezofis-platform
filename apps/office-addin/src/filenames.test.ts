import { readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

// Windows (where the add-ins are developed and tested) ignores letter case in file names, and an import without an
// extension then picks the first match: `./FindFilters` loaded findFilters.ts instead of FindFilters.tsx and the pane
// could not start. Linux (CI) told them apart, so nothing failed here. No two files may differ only in case or extension.
function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n)
    return statSync(p).isDirectory() ? files(p) : [p]
  })
}

it('has no two source files that Windows would mix up', () => {
  const root = join(__dirname)
  const seen = new Map<string, string>()
  const clashes: string[] = []
  for (const f of files(root)) {
    const rel = relative(root, f)
    const key = rel.replace(/\.(tsx?|jsx?|mts)$/i, '').toLowerCase()
    if (/\.(tsx?|jsx?|mts)$/i.test(rel) && seen.has(key)) clashes.push(`${seen.get(key)} / ${rel}`)
    else seen.set(key, rel)
  }
  expect(clashes).toEqual([])
})
