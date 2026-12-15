import { startAddin } from './boot'
import type { HostConfig } from './App'
import type { Host } from './host'
import './ui/base.css'

// One page for every Office app: Office says which app opened it, and only that app's configuration is loaded.
const CONFIGS: Record<Host, () => Promise<{ default: HostConfig }>> = {
  outlook: () => import('../config/outlook'),
  word: () => import('../config/word'),
}

startAddin(async (host) => {
  const [{ App }, { default: config }] = await Promise.all([import('./App'), CONFIGS[host]()])
  return { App: () => <App config={config} /> }
})
