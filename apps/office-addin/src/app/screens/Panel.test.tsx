import { cleanup, fireEvent, render, screen } from '@testing-library/react'

import { PanelHeader, startTab, type PanelTab } from './Panel'

const TABS: PanelTab<'a' | 'b'>[] = [
  { id: 'a', icon: 'spark', label: 'Tab A', title: 'A' },
  { id: 'b', icon: 'search', label: 'Tab B', title: 'B' },
]

describe('panel', () => {
  afterEach(cleanup)

  it('opens the ribbon button tab, then the remembered tab, then the first tab', () => {
    expect(startTab(TABS, '?tab=b', 'a')).toBe('b')
    expect(startTab(TABS, '?tab=x', 'b')).toBe('b')
    expect(startTab(TABS, '', 'x')).toBe('a')
  })

  it('shows the open tab as pressed with its title', () => {
    const onTab = vi.fn()
    render(<PanelHeader tabs={TABS} tab="b" onTab={onTab} name="Priya Shah" />)
    expect(screen.getByText('B').className).toBe('ptitle')
    expect(screen.getByLabelText('Tab B').getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(screen.getByLabelText('Tab A'))
    expect(onTab).toHaveBeenCalledWith('a')
  })
})
