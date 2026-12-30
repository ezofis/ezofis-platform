// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderWithProviders } from '@/test-utils/renderWithProviders'
import AgentSaveBar from './AgentSaveBar'

afterEach(cleanup)

const mount = (over: Partial<Parameters<typeof AgentSaveBar>[0]> = {}) => {
  const onKind = vi.fn()
  renderWithProviders(
    <AgentSaveBar
      gated={false}
      problems={[]}
      save={{ kind: 'idle' }}
      usedBy={null}
      dirty
      onKind={onKind}
      onReload={vi.fn()}
      onSave={vi.fn()}
      {...over}
    />,
  )
  return onKind
}

const result = () => screen.getByTestId('agent-save-result').textContent

describe('AgentSaveBar', () => {
  it('offers "Publish as a new version" and "Make a copy" (no "Coming soon")', () => {
    const onKind = mount()
    expect(screen.queryByText('Coming soon')).toBeNull()
    fireEvent.click(screen.getByText('Make a copy'))
    expect(onKind).toHaveBeenCalledWith('copy')
  })

  it('says who gets the changes, from the Setup choice', () => {
    mount({ target: 'all' })
    expect(result()).toContain(
      'All workflows that use this agent get these changes.',
    )
    cleanup()
    mount({ target: 'workflow' })
    expect(result()).toContain('Only this workflow gets these changes')
  })

  it('cannot make a copy before the workflow is saved', () => {
    const onKind = mount({ copyBlockedReason: 'Save the workflow first.' })
    fireEvent.click(screen.getByText('Make a copy'))
    expect(onKind).not.toHaveBeenCalled()
  })

  it('on a copy, "all workflows" is blocked for a non-admin and Save is off', () => {
    mount({
      isCopy: true,
      scopeBlockedReason: 'Only an admin can.',
      target: 'all',
    })
    expect(result()).toContain('Only an admin can.')
    expect(screen.getByText('Save').closest('button')!.disabled).toBe(true)
  })
})
