// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import useRefreshOnStepChange from './useRefreshOnStepChange'

const setup = (initial: {
  activityId?: string
  stage?: string
  status?: string
}) => {
  const client = new QueryClient()
  const spy = vi.spyOn(client, 'invalidateQueries')
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  )
  const view = renderHook((step) => useRefreshOnStepChange(step), {
    initialProps: initial,
    wrapper,
  })
  return { spy, view }
}

describe('useRefreshOnStepChange', () => {
  it('does nothing on the first render or while the step stays the same', () => {
    const { spy, view } = setup({ activityId: 'a1', stage: 'Qualify' })
    view.rerender({ activityId: 'a1', stage: 'Qualify' })
    expect(spy).not.toHaveBeenCalled()
  })

  it("refreshes the ticket's agent runs and the request lists once when the step changes", () => {
    const { spy, view } = setup({
      activityId: 'a1',
      stage: 'FTL Qualify',
      status: 'Sent',
    })
    view.rerender({ activityId: 'a2', stage: 'Qualify', status: 'Qualified' })
    expect(spy).toHaveBeenCalledWith({ queryKey: ['agent-runs'] })
    expect(spy).toHaveBeenCalledWith({ queryKey: ['inbox'] })
    expect(spy).toHaveBeenCalledTimes(2)
    view.rerender({ activityId: 'a2', stage: 'Qualify', status: 'Qualified' })
    expect(spy).toHaveBeenCalledTimes(2)
  })
})
