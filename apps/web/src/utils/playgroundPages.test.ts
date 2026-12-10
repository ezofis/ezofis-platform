import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

// The API Playground (public/playground, "EZOFIS Developers") is plain static HTML with one stylesheet,
// css/dev.css. Pages that moved in the December 2026 redesign are kept as redirects so old links still work.
const playgroundDir = resolve(process.cwd(), 'public/playground')
const pages = readdirSync(playgroundDir).filter((name) =>
  name.endsWith('.html'),
)
const read = (page: string) =>
  readFileSync(resolve(playgroundDir, page), 'utf8')
const isRedirect = (html: string) => html.includes('http-equiv="refresh"')
const screens = pages.filter((page) => !isRedirect(read(page)))
const redirects = pages.filter((page) => isRedirect(read(page)))

describe('API Playground pages', () => {
  it('has every screen of the menu', () => {
    expect(screens.sort()).toEqual(
      [
        'api-reference.html',
        'connect.html',
        'console.html',
        'index.html',
        'keys.html',
        'logs.html',
      ].sort(),
    )
  })

  it('keeps the old addresses as redirects', () => {
    expect(redirects.sort()).toEqual(
      [
        'ai.html',
        'move-next.html',
        'playground-documentation.html',
        'upload-file.html',
        'usage-report.html',
        'workflow-start.html',
      ].sort(),
    )
  })

  it.each(redirects)('%s points at a screen that exists', (page) => {
    const target = /url=([^"?#]+)/.exec(read(page))?.[1] ?? ''
    expect(screens).toContain(target)
  })

  it.each(screens)(
    '%s uses the shared stylesheet and shell, and no CDN CSS',
    (page) => {
      const html = read(page)
      expect(html).toContain('css/dev.css')
      expect(html).toContain('js/dev-shell.js')
      expect(html).not.toContain('cdn.tailwindcss.com')
    },
  )

  it.each(screens)('%s only links local files that exist', (page) => {
    const html = read(page)
    const local = [...html.matchAll(/(?:src|href)="((?:css|js)\/[^"?]+)/g)].map(
      (m) => m[1],
    )
    expect(local.length).toBeGreaterThan(0)
    for (const file of local)
      expect(existsSync(resolve(playgroundDir, file)), file).toBe(true)
  })

  it.each(screens)('%s never puts a key into generated code', (page) => {
    // Code samples read the key from an environment variable; a literal "pg_" key must never be built in.
    expect(read(page)).not.toMatch(/X-API-Key: pg_/)
  })
})
