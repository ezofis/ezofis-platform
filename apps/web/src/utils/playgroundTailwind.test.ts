import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

// The API Playground (public/playground) is plain static HTML. Its Tailwind CSS is prebuilt
// (`npm run playground:css`), because the Tailwind Play CDN broke the layout in Safari/WebKit.
const playgroundDir = resolve(process.cwd(), 'public/playground')
const pages = readdirSync(playgroundDir).filter((name) =>
  name.endsWith('.html'),
)
const css = readFileSync(
  resolve(playgroundDir, 'css/playground-tailwind.css'),
  'utf8',
)

describe('API Playground Tailwind CSS', () => {
  it('finds the playground pages', () => {
    expect(pages).toContain('index.html')
  })

  it.each(pages)('%s does not use the Tailwind Play CDN', (page) => {
    const html = readFileSync(resolve(playgroundDir, page), 'utf8')
    expect(html).not.toContain('cdn.tailwindcss.com')
  })

  it.each(pages)(
    '%s links the prebuilt Tailwind CSS last in <head>',
    (page) => {
      const html = readFileSync(resolve(playgroundDir, page), 'utf8')
      const head = html.slice(0, html.indexOf('</head>'))
      const link = head.lastIndexOf('css/playground-tailwind.css')
      expect(link).toBeGreaterThan(-1)
      // Nothing that adds styles may come after it, so Tailwind keeps the CDN's cascade order.
      expect(head.slice(link)).not.toMatch(/<link|<style/)
    },
  )

  it('has the layout classes the pages need', () => {
    for (const rule of [
      '.flex{display:flex}',
      '.hidden{display:none}',
      '.flex-1{',
      '.items-center{',
    ]) {
      expect(css).toContain(rule)
    }
  })
})
