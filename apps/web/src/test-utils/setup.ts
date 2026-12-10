import { addAPIProvider } from '@iconify/react'

// Every test file: <Icon> downloads missing icons over the network on a timer. In tests there is no icon API, and a
// download that ends after a test file's browser (jsdom) is torn down crashes with "window is not defined", failing
// the whole run. An empty provider stops Iconify from scheduling any download.
addAPIProvider('', { resources: [] })
