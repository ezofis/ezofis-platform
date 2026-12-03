import { describe, expect, it } from 'vitest'
import {
  type ChoiceDetails,
  getChoiceCard,
  hasChoiceCards,
} from './choiceDetails'

const option = 'Door Operators — SGV2 Platform'

const field = (optionDetails?: ChoiceDetails) => ({
  settings: { specific: { optionDetails } },
})

describe('choice details', () => {
  it('shows plain choices when none has details', () => {
    expect(hasChoiceCards(field(), [option])).toBe(false)
    expect(
      hasChoiceCards(field({ [option]: { description: '  ' } }), [option]),
    ).toBe(false)
    expect(getChoiceCard(field(), option).title).toBe(option)
  })

  it('leaves the tag out of the title when the choice ends with it', () => {
    const details = { [option]: { tag: 'SGV2 Platform' } }
    expect(hasChoiceCards(field(details), [option])).toBe(true)
    expect(getChoiceCard(field(details), option)).toEqual({
      description: '',
      tag: 'SGV2 Platform',
      title: 'Door Operators',
    })
  })

  it('keeps the whole choice as the title otherwise', () => {
    const titleFor = (choice: string, tag: string) =>
      getChoiceCard(field({ [choice]: { tag } }), choice).title
    expect(titleFor('Roller Guides', 'WRG Series')).toBe('Roller Guides')
    // no separator before the tag, or nothing left without it
    expect(titleFor('Safety Gear', 'Gear')).toBe('Safety Gear')
    expect(titleFor('WRG', 'WRG')).toBe('WRG')
  })
})
