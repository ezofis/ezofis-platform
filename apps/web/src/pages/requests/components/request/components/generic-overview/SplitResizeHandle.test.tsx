// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useRightPaneWidth } from './SplitResizeHandle'

describe('useRightPaneWidth', () => {
  beforeEach(() => {
    const saved = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => saved.set(key, value),
    })
  })

  it('follows the default until the user picks a width, then keeps theirs', () => {
    const { rerender, result } = renderHook(
      ({ pct }) => useRightPaneWidth(pct),
      { initialProps: { pct: 50 } },
    )
    expect(result.current.rightPct).toBe(50)
    // The file name arrives after the first render: the email default applies then.
    rerender({ pct: 65 })
    expect(result.current.rightPct).toBe(65)
    act(() => result.current.setRightPct(40))
    rerender({ pct: 65 })
    expect(result.current.rightPct).toBe(40)
  })
})
