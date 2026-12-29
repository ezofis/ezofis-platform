import { describe, expect, it } from 'vitest'
import { requestTabLabel } from './requestTabLabel'

const tabs = [
  { label: 'Inbox', value: 'Inbox' },
  { label: 'Sent', value: 'Sent' },
  { label: 'Completed', value: 'Closed' },
]

describe('requestTabLabel', () => {
  it('shows the tab text for an internal key', () => {
    expect(requestTabLabel(tabs, 'Closed')).toBe('Completed')
  })

  it('leaves a tab text as it is', () => {
    expect(requestTabLabel(tabs, 'Completed')).toBe('Completed')
  })

  it('keeps a value that has no tab', () => {
    expect(requestTabLabel(tabs, 'Details')).toBe('Details')
  })
})
