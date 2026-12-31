import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import Icon from '@/components/base/icon/Icon'
import InputText from '@/components/base/inputs/InputText'

type Props = {
  hint?: string
  label: string
  placeholder?: string
  value: string[]
  onChange: (value: string[]) => void
}

/** Type a value and press Enter to add it; each value is a removable chip. */
const ChipsInput = ({ hint, label, placeholder, value, onChange }: Props) => {
  const { t } = useLingui()
  const [text, setText] = useState('')

  const add = () => {
    const next = text.trim()
    if (next && !value.includes(next)) onChange([...value, next])
    setText('')
  }

  return (
    <div className='space-y-2'>
      <div
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            add()
          }
        }}
      >
        <InputText
          description={hint}
          label={label}
          placeholder={placeholder ?? t`Type and press Enter`}
          value={text}
          onBlur={add}
          onChange={setText}
        />
      </div>
      {value.length > 0 && (
        <div className='flex flex-wrap gap-1.5'>
          {value.map((chip) => (
            <span
              className='inline-flex items-center gap-1 rounded-full bg-gray-3 py-1 pr-1.5 pl-3 text-12 font-medium text-gray-12'
              key={chip}
            >
              {chip}
              <button
                aria-label={t`Remove ${chip}`}
                className='flex size-4 items-center justify-center rounded-full text-gray-11 transition-colors hover:bg-gray-5 hover:text-gray-12'
                type='button'
                onClick={() => onChange(value.filter((x) => x !== chip))}
              >
                <Icon className='size-3' name='lucide:x' />
              </button>
            </span>
          ))}
        </div>
      )}
    </div>
  )
}

export default ChipsInput
