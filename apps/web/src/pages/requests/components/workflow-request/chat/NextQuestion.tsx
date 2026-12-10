import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import type { ChatMissing } from '@/api/v6/chatForms'
import Button from '@/components/base/button/Button'
import InputDate from '@/components/base/inputs/InputDate'
import InputSelect from '@/components/base/inputs/InputSelect'
import { toIsoDate } from '@/utils/parseDate'

const MAX_BUTTONS = 8

interface Props {
  /** How many more fields are missing after this one. */
  after: number
  question: ChatMissing
  onAnswer: (value: unknown, shown: string) => void
}

const inDays = (days: number) => {
  const date = new Date()
  date.setDate(date.getDate() + days)
  const two = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`
}

/** The one field being asked for, with a way to answer it by tapping. */
export default function NextQuestion({ after, question, onAnswer }: Props) {
  const { t } = useLingui()
  const [picked, setPicked] = useState<string[]>([])
  const { label, options = [], type } = question
  const many = type === 'multi_choice'

  const choose = (name: string) => {
    if (!many) return onAnswer(name, name)
    setPicked((prev) =>
      prev.includes(name) ? prev.filter((p) => p !== name) : [...prev, name],
    )
  }

  const pickDate = (value: string | null) => {
    const date = toIsoDate(value)
    if (date) onAnswer(date, date)
  }

  return (
    <div className='space-y-2' data-testid='chat-question'>
      <p className='text-13 font-semibold text-gray-12'>{label}</p>
      <div className='flex flex-wrap gap-2'>
        {type === 'boolean' ? (
          <>
            <Button
              label={t`Yes`}
              size='sm'
              variant='outline'
              onClick={() => onAnswer(true, t`Yes`)}
            />
            <Button
              label={t`No`}
              size='sm'
              variant='outline'
              onClick={() => onAnswer(false, t`No`)}
            />
          </>
        ) : null}
        {type === 'date' ? (
          <>
            <Button
              label={t`Tomorrow`}
              size='sm'
              variant='outline'
              onClick={() => onAnswer(inDays(1), t`Tomorrow`)}
            />
            <Button
              label={t`In a week`}
              size='sm'
              variant='outline'
              onClick={() => onAnswer(inDays(7), t`In a week`)}
            />
            <Button
              label={t`In two weeks`}
              size='sm'
              variant='outline'
              onClick={() => onAnswer(inDays(14), t`In two weeks`)}
            />
            <InputDate
              aria-label={label}
              placeholder={t`Pick a date`}
              value={null}
              onChange={pickDate}
            />
          </>
        ) : null}
        {options.length <= MAX_BUTTONS || many
          ? options.map((name) => (
              <Button
                key={name}
                label={picked.includes(name) ? `✓ ${name}` : name}
                size='sm'
                variant='outline'
                onClick={() => choose(name)}
              />
            ))
          : null}
        {picked.length ? (
          <Button
            label={t`Done`}
            size='sm'
            onClick={() => onAnswer(picked, picked.join(', '))}
          />
        ) : null}
      </div>
      {options.length > MAX_BUTTONS && !many ? (
        <InputSelect
          options={options.map((name) => ({ id: name, name }))}
          placeholder={t`Choose one`}
          value={null}
          onChange={(option) => option && choose(option.name)}
        />
      ) : null}
      {after > 0 ? (
        <p className='text-12 text-gray-10'>{t`${after} more after this`}</p>
      ) : null}
    </div>
  )
}
