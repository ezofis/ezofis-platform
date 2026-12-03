import Icon from '@/components/base/icon/Icon'
import InputCheckboxCard from '@/components/base/inputs/InputCheckboxCard'
import InputRadioCard from '@/components/base/inputs/InputRadioCard'
import { type ChoiceFieldLike, getChoiceCard } from '@/helpers/choiceDetails'
import cn from '@/utils/cn'

interface Props {
  // Most cards in one row (the field's "Choices layout"); 0 fits as many as it can
  columns: number
  field: ChoiceFieldLike
  options: string[]
  selected: string[]
  disabled?: boolean
  multiple?: boolean
  onSelect: (option: string) => void
}

const ChoiceCards = ({
  columns,
  disabled,
  field,
  multiple,
  options,
  selected,
  onSelect,
}: Props) => {
  const Card = multiple ? InputCheckboxCard : InputRadioCard
  const perRow = Math.min(columns, options.length)
  // Wraps to fewer columns before a card gets narrower than 11rem
  const minWidth =
    perRow > 0
      ? `max(11rem, calc((100% - ${(perRow - 1) * 0.75}rem) / ${perRow}))`
      : '11rem'

  return (
    <div
      className='grid w-full gap-3'
      role={multiple ? 'group' : 'radiogroup'}
      style={{
        gridTemplateColumns: `repeat(auto-fill, minmax(min(100%, ${minWidth}), 1fr))`,
      }}
    >
      {options.map((option) => {
        const isSelected = selected.includes(option)
        const { description, tag, title } = getChoiceCard(field, option)
        return (
          <Card
            checked={isSelected}
            disabled={disabled}
            key={option}
            className={cn(
              'animate-in fade-in h-full border-gray-3 bg-surface p-4 text-left transition-all duration-200',
              !disabled &&
                'cursor-pointer hover:border-primary-5 active:scale-[0.99]',
              isSelected && 'border-primary-9 bg-primary-1',
              disabled && 'cursor-not-allowed opacity-70',
            )}
            onClick={() => onSelect(option)}
          >
            <div className='flex items-start justify-between gap-2'>
              <span className='text-13 font-semibold text-gray-13'>
                {title}
              </span>
              {(isSelected || multiple) && (
                <Icon
                  name={isSelected ? 'lucide:check-circle-2' : 'lucide:square'}
                  className={cn(
                    'size-4 shrink-0',
                    isSelected ? 'text-primary-9' : 'text-gray-6',
                  )}
                />
              )}
            </div>
            {tag && (
              <div className='mt-1 text-11 font-semibold tracking-wide text-primary-9 uppercase'>
                {tag}
              </div>
            )}
            {description && (
              <div className='mt-1.5 text-12 text-pretty whitespace-pre-line text-gray-10'>
                {description}
              </div>
            )}
          </Card>
        )
      })}
    </div>
  )
}

ChoiceCards.displayName = 'ChoiceCards'
export default ChoiceCards
