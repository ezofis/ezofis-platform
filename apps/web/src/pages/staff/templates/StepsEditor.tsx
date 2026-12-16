import { useLingui } from '@lingui/react/macro'
import IconButton from '@/components/base/button/IconButton'
import InputText from '@/components/base/inputs/InputText'
import SortableContainer from '@/components/base/sortable/SortableContainer'
import SortableItem from '@/components/base/sortable/SortableItem'

type Props = {
  addLabel: string
  hint?: string
  label: string
  placeholder?: string
  value: string[]
  onChange: (value: string[]) => void
}

/** The ordered parts shown on a card: one row per step, with move and remove. */
const StepsEditor = ({
  addLabel,
  hint,
  label,
  placeholder,
  value,
  onChange,
}: Props) => {
  const { t } = useLingui()

  const update = (index: number, text: string) =>
    onChange(value.map((x, i) => (i === index ? text : x)))
  const reorder = (ids: string[]) =>
    onChange(ids.map((id) => value[Number(id)]))

  return (
    <div className='space-y-3'>
      <div className='flex items-start justify-between gap-3'>
        <div className='space-y-1'>
          <div className='text-13 font-medium text-gray-12'>{label}</div>
          {hint && <div className='text-12 text-gray-11'>{hint}</div>}
        </div>
        <IconButton
          color='gray'
          icon='lucide:plus'
          size='sm'
          tooltip={addLabel}
          variant='outline'
          onClick={() => onChange([...value, ''])}
        />
      </div>
      <SortableContainer
        items={value.map((_, i) => String(i))}
        onItemsChange={reorder}
      >
        {value.map((step, index) => (
          <SortableItem
            className='mb-2 gap-2'
            handlerPosition='before'
            id={String(index)}
            key={index}
          >
            <span className='flex size-6 shrink-0 items-center justify-center rounded-full bg-primary-3 text-12 font-medium text-primary-11'>
              {index + 1}
            </span>
            <div className='min-w-0 flex-1'>
              <InputText
                placeholder={placeholder}
                value={step}
                onChange={(v) => update(index, v)}
              />
            </div>
            <IconButton
              color='gray'
              icon='lucide:trash-2'
              size='sm'
              tooltip={t`Remove`}
              variant='ghost'
              onClick={() => onChange(value.filter((_, i) => i !== index))}
            />
          </SortableItem>
        ))}
      </SortableContainer>
    </div>
  )
}

export default StepsEditor
