// @vitest-environment jsdom
import { _api, loadIcons } from '@iconify/react'
import { expect, it, vi } from 'vitest'

it('never downloads icons in tests', async () => {
  // Iconify keeps its own fetch from when it was loaded, so a spy on the global one would see nothing.
  const fetchSpy = vi.fn(() => Promise.reject(new Error('offline')))
  _api.setFetch(fetchSpy)
  loadIcons(['lucide:some-icon'])
  await new Promise((resolve) => setTimeout(resolve, 50))

  expect(fetchSpy).not.toHaveBeenCalled()
})
