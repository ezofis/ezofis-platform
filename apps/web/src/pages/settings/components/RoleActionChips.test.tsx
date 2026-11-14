// @vitest-environment jsdom
import { i18n } from '@lingui/core'
import { I18nProvider } from '@lingui/react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import RoleActionChips from './RoleActionChips'

afterEach(cleanup)

beforeAll(() => {
  i18n.load('en', {})
  i18n.activate('en')
})

const renderChips = (actions: string[], onToggle = vi.fn()) => {
  render(
    <I18nProvider i18n={i18n}>
      <RoleActionChips
        actions={actions}
        categoryName='Agent Builder'
        onToggle={onToggle}
      />
    </I18nProvider>,
  )
  return onToggle
}

describe('RoleActionChips', () => {
  it('shows seven chips and marks the held actions as pressed', () => {
    renderChips(['view', 'edit'])
    const chips = screen.getAllByRole('button')
    expect(chips).toHaveLength(7)
    const pressed = chips
      .filter((c) => c.getAttribute('aria-pressed') === 'true')
      .map((c) => c.getAttribute('data-action'))
    expect(pressed).toEqual(['view', 'edit'])
  })

  it('reports the toggled action', () => {
    const onToggle = renderChips(['view'])
    fireEvent.click(screen.getByText('Approve'))
    expect(onToggle).toHaveBeenCalledWith('approve')
  })
})
