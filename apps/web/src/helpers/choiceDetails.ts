// Extra text a form author can give a Single / Multiple Choice option
// (`settings.specific.optionDetails`, keyed by the option's exact text). The
// stored answer stays the option text, so rules and saved values don't change.
export interface ChoiceDetail {
  description?: string
  tag?: string
}

export type ChoiceDetails = Record<string, ChoiceDetail>

// Any field shape that carries the builder's settings
export interface ChoiceFieldLike {
  settings?: { specific?: { optionDetails?: ChoiceDetails } }
}

// "Door Operators — SGV2 Platform" with the tag "SGV2 Platform" is titled
// "Door Operators", so the tag isn't shown twice.
const withoutTag = (option: string, tag: string): string => {
  if (!option.toLowerCase().endsWith(tag.toLowerCase())) return option
  const head = option.slice(0, -tag.length)
  const title = head.replace(/\s+[-–—|]\s+$/, '')
  return title !== head && title ? title : option
}

export const getChoiceCard = (
  field: ChoiceFieldLike | null | undefined,
  option: string,
) => {
  const details: ChoiceDetails | undefined =
    field?.settings?.specific?.optionDetails
  const tag = details?.[option]?.tag?.trim() || ''
  return {
    description: details?.[option]?.description?.trim() || '',
    tag,
    title: tag ? withoutTag(option, tag) : option,
  }
}

// Choices are drawn as cards once any of them has a tag or a description
export const hasChoiceCards = (
  field: ChoiceFieldLike | null | undefined,
  options: string[],
): boolean =>
  options.some((option) => {
    const { description, tag } = getChoiceCard(field, option)
    return Boolean(description || tag)
  })
