import { _api } from '@iconify/react'

// Every test file: <Icon> downloads missing icons from the public Iconify API. A download that ends after a test file's
// browser (jsdom) is torn down crashes with "window is not defined", failing the whole run. This loader never asks for
// anything. (addAPIProvider with no resources does not work: Iconify ignores it and keeps its own address.)
_api.setAPIModule('', { prepare: () => [], send: () => undefined })
