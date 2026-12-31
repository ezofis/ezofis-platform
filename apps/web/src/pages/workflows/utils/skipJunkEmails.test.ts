import { describe, expect, it } from 'vitest'
import newMailStepData from './skipJunkEmails'

describe('newMailStepData', () => {
  it('skips junk on a new Gmail or Outlook step', () => {
    expect(newMailStepData('gmail')).toEqual({ skipJunkEmails: true })
    expect(newMailStepData('outlook')).toEqual({ skipJunkEmails: true })
    expect(newMailStepData('gmail', { toolType: 'manual_user' })).toEqual({
      skipJunkEmails: true,
    })
  })

  it('leaves other steps alone', () => {
    expect(newMailStepData('manual_user')).toEqual({})
    expect(newMailStepData(undefined)).toEqual({})
  })

  it('keeps the choice of a step that already was a mail step', () => {
    expect(newMailStepData('outlook', { toolType: 'gmail' })).toEqual({})
  })
})
