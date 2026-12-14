import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'

import { ErrorState, Loading, SLOW_AFTER_MS } from './States'

describe('loading and error states', () => {
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  it('shows what is loading, and says it is still working once it takes long', () => {
    vi.useFakeTimers()
    render(<Loading text="Loading your repositories…" />)
    expect(screen.getByRole('status').textContent).toBe('Loading your repositories…')
    act(() => vi.advanceTimersByTime(SLOW_AFTER_MS + 10))
    expect(screen.getByText(/Still working/)).toBeTruthy()
  })

  it('shows the problem with Try again', () => {
    const onRetry = vi.fn()
    render(<ErrorState message="Could not load your repositories." onRetry={onRetry} />)
    expect(screen.getByRole('alert').textContent).toContain('Could not load your repositories.')
    fireEvent.click(screen.getByText('Try again'))
    expect(onRetry).toHaveBeenCalled()
  })

  it('has no button when there is nothing to retry', () => {
    render(<ErrorState message="No access." />)
    expect(screen.queryByRole('button')).toBeNull()
  })
})
