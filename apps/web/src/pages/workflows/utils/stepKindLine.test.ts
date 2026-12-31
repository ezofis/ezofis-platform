import { describe, expect, it } from 'vitest'
import type { StepKind } from './stepIssues'
import { stepKindLine } from './stepKindLine'

const labels = {
  email: 'Email',
  human: 'Human task',
  start: 'Start',
} as Record<StepKind, string>
const otherLabels = {
  email: 'Mailbox',
  human: 'Done by a person',
  start: 'Human task',
} as Record<StepKind, string>

const line = (name: string, kind: StepKind) =>
  stepKindLine(name, kind, labels, otherLabels)

describe('stepKindLine', () => {
  it('shows the step type under a different name', () => {
    expect(line('Manager approval', 'human')).toBe('Human task')
    expect(line('Invoices inbox', 'email')).toBe('Email')
  })

  it('uses the other wording when the name already says the type', () => {
    expect(line('Start', 'start')).toBe('Human task')
    expect(line('Email', 'email')).toBe('Mailbox')
    expect(line('human task 2', 'human')).toBe('Done by a person')
  })

  it('matches whole words only', () => {
    expect(line('Restart order', 'start')).toBe('Start')
  })
})
