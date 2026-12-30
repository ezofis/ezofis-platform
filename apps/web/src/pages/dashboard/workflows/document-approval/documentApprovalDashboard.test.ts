import { describe, expect, it } from 'vitest'
import { isPromptOnly, promptOnlySchema } from './documentApprovalDashboard'

describe('Document Approval dashboard prompt', () => {
  it('is saved as a prompt with nothing built yet', () => {
    const saved = promptOnlySchema('wf-1')

    expect(saved.message).toContain('Document Approval')
    expect(saved.workflow_id).toBe('wf-1')
    expect(isPromptOnly(saved)).toBe(true)
  })

  it('is not prompt-only once it has a KPI', () => {
    const built = {
      ...promptOnlySchema('wf-1'),
      kpis: [
        {
          agg: 'count' as const,
          description: '',
          enabled: true,
          id: 'total',
          label: 'Total',
          order: 1,
        },
      ],
    }

    expect(isPromptOnly(built)).toBe(false)
    expect(isPromptOnly(null)).toBe(false)
  })
})
