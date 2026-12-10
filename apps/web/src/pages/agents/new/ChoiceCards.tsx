import { memo } from 'react'
import InputRadioCard from '@/components/base/inputs/InputRadioCard'
import cn from '@/utils/cn'

export interface Choice<T extends string> {
  description: string
  icon: string
  id: T
  label: string
}

interface Props<T extends string> {
  columns: 2 | 3
  heading: string
  options: Array<Choice<T>>
  value: T
  onChange: (value: T) => void
}

/**
 * One question answered with option cards. Memoised: typing in the form's text
 * fields does not redraw the cards (redrawing them on every key made them flicker).
 */
const ChoiceCards = <T extends string>({
  columns,
  heading,
  options,
  value,
  onChange,
}: Props<T>) => (
  <section>
    {/* Same look as the inputs' own labels, so every question on the card reads alike. */}
    <h3 className='mb-2 text-13 font-medium text-gray-11'>{heading}</h3>
    <div
      className={cn(
        'grid gap-3',
        columns === 3 ? 'sm:grid-cols-3' : 'sm:grid-cols-2',
      )}
    >
      {options.map((o) => (
        <InputRadioCard
          checked={value === o.id}
          className='group cursor-pointer transition-colors duration-150 hover:border-primary-7'
          description={o.description}
          icon={o.icon}
          key={o.id}
          label={o.label}
          size='sm'
          value={o.id}
          onClick={() => onChange(o.id)}
        />
      ))}
    </div>
  </section>
)

export default memo(ChoiceCards) as typeof ChoiceCards
