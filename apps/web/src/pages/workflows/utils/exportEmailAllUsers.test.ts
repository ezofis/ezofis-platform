import { describe, expect, it } from 'vitest'
import { exportWorkflow } from './exportWorkflow'

const startSettings = (data: Record<string, unknown>) => {
  const node = {
    data: { toolType: 'gmail', type: 'trigger', ...data },
    id: 'm',
    position: { x: 0, y: 0 },
    type: 'custom',
  }
  const json = exportWorkflow([node], []) as unknown as {
    blocks: { settings: { allUsers?: boolean } }[]
  }
  return json.blocks[0].settings
}

describe('exportWorkflow: who can use an Email step', () => {
  it('saves "All users" as the all users mark', () => {
    expect(startSettings({ uploadAccess: 'all' }).allUsers).toBe(true)
    expect(
      startSettings({ mailboxAccess: 'all', uploadAccess: 'none' }).allUsers,
    ).toBe(true)
  })

  it('drops the mark when only picked people, or nobody, may use it', () => {
    expect(
      startSettings({ allUsers: true, uploadAccess: 'selected' }).allUsers,
    ).toBe(false)
    expect(
      startSettings({ mailboxAccess: 'off', uploadAccess: 'none' }).allUsers,
    ).toBe(false)
  })

  it('marks a start step nobody has touched, which shows "All users"', () => {
    expect(startSettings({}).allUsers).toBe(true)
  })

  it('leaves a step with picked people, or one that does not start the workflow', () => {
    expect(startSettings({ users: ['u1'] }).allUsers).toBeUndefined()
    expect(startSettings({ type: 'action' }).allUsers).toBeUndefined()
  })
})
