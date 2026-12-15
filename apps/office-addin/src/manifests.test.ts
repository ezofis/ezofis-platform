// Checks every add-in's three manifests stay in step: well-formed XML, one Id each (unique across all six), every URL
// on its own environment, the ribbon buttons of the prototype, and the task pane page the build produces.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const ENVS = {
  dev: 'https://localhost:3100/',
  nonprod: 'https://dev.ezofis.com/office-addin/',
  prod: 'https://cloud.ezofis.com/office-addin/',
} as const
type Env = keyof typeof ENVS

const HOSTS = ['outlook', 'word'] as const
type Host = (typeof HOSTS)[number]

/**
 * Elements by their local name and id. Manifest resources are prefixed (`<bt:Url>`), and CSS selectors such as
 * `Url[id=…]` only match prefixed XML elements in some jsdom versions; local names work everywhere.
 */
function byName(doc: Document | Element, localName: string, id?: string): Element[] {
  return [...doc.getElementsByTagName('*')].filter((e) => e.localName === localName && (id === undefined || e.getAttribute('id') === id))
}

function load(host: Host, env: Env): Document {
  const xml = readFileSync(resolve(__dirname, `../manifest/${host}.${env}.xml`), 'utf8')
  return new DOMParser().parseFromString(xml, 'application/xml')
}

const ALL = HOSTS.flatMap((host) => (Object.keys(ENVS) as Env[]).map((env) => ({ host, env, doc: load(host, env) })))
const pkg = JSON.parse(readFileSync(resolve(__dirname, '../package.json'), 'utf8')) as { version: string }

describe('Manifests (Outlook and Word)', () => {
  it('Ids are unique across both add-ins and all environments', () => {
    const ids = ALL.map(({ doc }) => doc.getElementsByTagName('Id')[0]?.textContent)
    expect(new Set(ids).size).toBe(6)
  })
})

describe.each(HOSTS)('%s manifests', (host) => {
  const docs = Object.fromEntries(ALL.filter((m) => m.host === host).map((m) => [m.env, m.doc])) as Record<Env, Document>

  it('are well-formed XML', () => {
    for (const doc of Object.values(docs)) expect(doc.getElementsByTagName('parsererror')).toHaveLength(0)
  })

  it('carry the same version as package.json (Office uses it to notice updates)', () => {
    for (const doc of Object.values(docs)) expect(doc.getElementsByTagName('Version')[0]?.textContent).toBe(`${pkg.version}.0`)
  })

  it('each have their own Id', () => {
    const ids = Object.values(docs).map((d) => d.getElementsByTagName('Id')[0]?.textContent)
    expect(new Set(ids).size).toBe(3)
  })

  it('point every URL at their own environment', () => {
    for (const [env, base] of Object.entries(ENVS)) {
      const urls = [...docs[env as Env].querySelectorAll('[DefaultValue^="https://"]')]
        .map((e) => e.getAttribute('DefaultValue')!)
        .filter((u) => !u.startsWith('https://www.ezofis.com'))
      expect(urls.length).toBeGreaterThan(5)
      for (const url of urls) expect(url.startsWith(base)).toBe(true)
    }
  })

  it('have one EZOFIS button, with the logo, that opens the panel', () => {
    for (const [env, base] of Object.entries(ENVS)) {
      const doc = docs[env as Env]
      const controls = byName(doc, 'Control')
      expect(controls.map((c) => c.getAttribute('id'))).toEqual(['ezofis.open'])
      const label = byName(controls[0]!, 'Label')[0]?.getAttribute('resid') ?? undefined
      expect(byName(doc, 'String', label)[0]?.getAttribute('DefaultValue')).toBe('EZOFIS')
      expect(byName(controls[0]!, 'Image').map((i) => i.getAttribute('resid'))).toEqual(['Icon.16', 'Icon.32', 'Icon.80'])
      const source = byName(controls[0]!, 'SourceLocation')[0]?.getAttribute('resid') ?? undefined
      expect(byName(doc, 'Url', source)[0]?.getAttribute('DefaultValue')).toBe(`${base}index.html`)
    }
  })

  it('open the one task pane page (index.html) that the build produces for every app', () => {
    for (const [env, base] of Object.entries(ENVS)) {
      expect(byName(docs[env as Env], 'SourceLocation')[0]?.getAttribute('DefaultValue')).toBe(`${base}index.html`)
    }
  })
})

describe('Word manifests', () => {
  const docs = ALL.filter((m) => m.host === 'word').map((m) => m.doc)

  it('are task pane add-ins for Word documents that may read and write the document', () => {
    for (const doc of docs) {
      expect(doc.documentElement.getAttribute('xsi:type')).toBe('TaskPaneApp')
      expect(byName(doc, 'Host').map((h) => h.getAttribute('Name') ?? h.getAttribute('xsi:type'))).toEqual(['Document', 'Document'])
      expect(doc.getElementsByTagName('Permissions')[0]?.textContent).toBe('ReadWriteDocument')
    }
  })

  it('put the button on its own EZOFIS tab, opening the one task pane', () => {
    for (const doc of docs) {
      const tab = byName(doc, 'CustomTab')
      expect(tab.map((t) => t.getAttribute('id'))).toEqual(['ezofis.tab'])
      const tabLabel = [...tab[0].children].find((c) => c.localName === 'Label')?.getAttribute('resid') ?? undefined
      expect(byName(doc, 'String', tabLabel)[0]?.getAttribute('DefaultValue')).toBe('EZOFIS')
      expect(byName(doc, 'TaskpaneId').map((t) => t.textContent)).toEqual(['ezofis.pane'])
    }
  })

})

describe('Outlook manifests', () => {
  const docs = ALL.filter((m) => m.host === 'outlook').map((m) => m.doc)

  it('put the button on its own EZOFIS tab when reading an email (classic Outlook)', () => {
    for (const doc of docs) {
      const point = byName(doc, 'ExtensionPoint').find((p) => p.getAttribute('xsi:type') === 'MessageReadCommandSurface')
      const tab = [...(point?.children ?? [])]
      expect(tab.map((t) => [t.localName, t.getAttribute('id')])).toEqual([['CustomTab', 'ezofis.tab']])
      // The tab's own label comes after its groups.
      expect([...tab[0]!.children].map((c) => c.localName)).toEqual(['Group', 'Label'])
      const tabLabel = [...tab[0]!.children].find((c) => c.localName === 'Label')?.getAttribute('resid') ?? undefined
      expect(byName(doc, 'String', tabLabel)[0]?.getAttribute('DefaultValue')).toBe('EZOFIS')
    }
  })

  it('keep a pinned pane open with no email selected (pinning, then no-item context, in schema order)', () => {
    for (const doc of docs) {
      const action = byName(doc, 'Action').find((x) => x.getAttribute('xsi:type') === 'ShowTaskpane')!
      expect([...action.children].map((c) => c.localName)).toEqual(['SourceLocation', 'SupportsPinning', 'SupportsNoItemContext'])
      expect(byName(action, 'SupportsNoItemContext')[0]?.textContent).toBe('true')
    }
  })

})
