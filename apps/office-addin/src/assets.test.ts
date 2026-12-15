// Every image a manifest names must exist in public/ at the size its name promises, or Office shows a blank icon.
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const MANIFESTS = ['outlook', 'word'].flatMap((host) => ['dev', 'nonprod', 'prod'].map((env) => `${host}.${env}`))

/** Width and height from a PNG's IHDR header. */
function pngSize(file: string): { width: number; height: number } {
  const bytes = readFileSync(file)
  expect(bytes.subarray(1, 4).toString('latin1')).toBe('PNG')
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
}

describe('Add-in icons', () => {
  const images = new Set<string>()
  for (const name of MANIFESTS) {
    const xml = readFileSync(resolve(__dirname, `../manifest/${name}.xml`), 'utf8')
    for (const [, path] of xml.matchAll(/(assets\/[\w-]+\.png)"/g)) images.add(path)
  }

  it('the manifests name the logo icons (also used by the EZOFIS button)', () => {
    expect([...images]).toEqual(expect.arrayContaining(['assets/icon-16.png', 'assets/icon-32.png', 'assets/icon-64.png',
      'assets/icon-80.png', 'assets/icon-128.png']))
  })

  it.each([...images])('%s exists, is square and has the size in its name', (path) => {
    const file = resolve(__dirname, '../public', path)
    expect(existsSync(file)).toBe(true)
    const size = Number(/-(\d+)\.png$/.exec(path)?.[1])
    expect(pngSize(file)).toEqual({ width: size, height: size })
  })
})
