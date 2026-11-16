import { describe, expect, it } from 'vitest'
import {
  allActions,
  buildActionsPayload,
  categoryHasActions,
  normalizeActions,
  readRoleActions,
  ROLE_ACTIONS,
  summarizeActions,
  toggleAction,
} from './roleActions'

describe('role actions', () => {
  it('knows the seven actions and which category takes them', () => {
    expect(ROLE_ACTIONS).toHaveLength(7)
    expect(categoryHasActions('agent-builder')).toBe(true)
    expect(categoryHasActions('workflow')).toBe(false)
  })

  it('toggles one action at a time, keeping the fixed order', () => {
    const afterRemove = toggleAction(allActions(), 'approve')
    expect(afterRemove).not.toContain('approve')
    expect(afterRemove).toHaveLength(6)
    expect(toggleAction(afterRemove, 'approve')).toEqual(allActions())
    expect(toggleAction([], 'manage')).toEqual(['manage'])
  })

  it('ignores unknown actions when normalizing', () => {
    expect(normalizeActions(['EDIT', 'bogus', 'view', 'view'])).toEqual([
      'view',
      'edit',
    ])
    expect(normalizeActions(undefined)).toEqual([])
  })

  it('builds the payload only for enabled categories that take actions', () => {
    const payload = buildActionsPayload([
      {
        actions: ['view', 'edit'],
        categoryKey: 'agent-builder',
        enabled: true,
      },
      { categoryKey: 'workflow', enabled: true },
    ])
    expect(payload).toEqual({ 'agent-builder': ['view', 'edit'] })
  })

  it('sends an empty list when every action was removed, and nothing when the category is off', () => {
    expect(
      buildActionsPayload([
        { actions: [], categoryKey: 'agent-builder', enabled: true },
      ]),
    ).toEqual({ 'agent-builder': [] })
    expect(
      buildActionsPayload([
        { actions: ['view'], categoryKey: 'agent-builder', enabled: false },
      ]),
    ).toEqual({})
  })

  it('defaults to all actions when a row has none chosen yet', () => {
    expect(
      buildActionsPayload([{ categoryKey: 'agent-builder', enabled: true }]),
    ).toEqual({ 'agent-builder': allActions() })
  })

  it('reads role detail actions, dropping categories that take none', () => {
    expect(
      readRoleActions({
        actions: { 'agent-builder': ['view', 'x'], 'workflow': ['view'] },
      }),
    ).toEqual({ 'agent-builder': ['view'] })
    expect(readRoleActions({})).toEqual({})
  })

  it('summarizes for the review step', () => {
    expect(summarizeActions(['edit', 'view'])).toBe('view, edit')
    expect(summarizeActions([])).toBe('')
  })
})
