// @vitest-environment jsdom
import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import useRefreshListsOnRequestClose from './useRefreshListsOnRequestClose'

const setup = (initial: { id: string } | null) => {
  const client = new QueryClient()
  const spy = vi.spyOn(client, 'invalidateQueries')
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  )
  const view = renderHook((item) => useRefreshListsOnRequestClose(item), {
    initialProps: initial,
    wrapper,
  })
  return { spy, view }
}

describe('useRefreshListsOnRequestClose', () => {
  it('does nothing while no request is open or when one is opened', () => {
    const { spy, view } = setup(null)
    view.rerender({ id: 'r1' })
    expect(spy).not.toHaveBeenCalled()
  })

  it('does nothing while the open request changes to another one (Next / Prev)', () => {
    const { spy, view } = setup({ id: 'r1' })
    view.rerender({ id: 'r2' })
    expect(spy).not.toHaveBeenCalled()
  })

  it('reloads the request lists once when the open request is closed', () => {
    const { spy, view } = setup({ id: 'r1' })
    view.rerender(null)
    expect(spy).toHaveBeenCalledWith({ queryKey: ['inbox'] })
    const calls = spy.mock.calls.length
    view.rerender(null)
    expect(spy).toHaveBeenCalledTimes(calls)
  })
})
