import { Trans, useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import type { ChoiceDetail, ChoiceDetails } from '@/helpers/choiceDetails'
import Icon from '@/components/base/icon/Icon'
import InputText from '@/components/base/inputs/InputText'
import InputTextarea from '@/components/base/inputs/InputTextarea'
import cn from '@/utils/cn'

interface Props {
  choices: string[]
  details?: ChoiceDetails
  onChange: (details: ChoiceDetails) => void
}

// Optional tag and description per typed choice
const ChoiceCardSettings = ({ choices, details = {}, onChange }: Props) => {
  const { t } = useLingui()
  const [open, setOpen] = useState(false)

  const update = (choice: string, patch: ChoiceDetail) => {
    const next = { ...details, [choice]: { ...details[choice], ...patch } }
    if (!next[choice].tag && !next[choice].description) delete next[choice]
    onChange(next)
  }

  if (choices.length === 0) return null

  return (
    <div className='space-y-3'>
      <button
        aria-expanded={open}
        className='flex w-full items-center justify-between rounded-lg py-1 text-left transition-colors outline-none hover:text-accent-primary focus-visible:ring-2 focus-visible:ring-primary-6'
        type='button'
        onClick={() => setOpen(!open)}
      >
        <span className='text-13 font-medium text-gray-11'>
          <Trans>Choice descriptions</Trans>
        </span>
        <Icon
          height={14}
          name='lucide:chevron-down'
          width={14}
          className={cn(
            'text-gray-9 transition-transform duration-200',
            open && 'rotate-180',
          )}
        />
      </button>

      {open && (
        <div className='animate-in fade-in slide-in-from-top-1 space-y-3 duration-200'>
          <p className='text-11 text-gray-9'>
            <Trans>
              Add a tag or description to show the choices as cards. A choice
              that ends with its tag, like “Pro — Yearly”, is titled without it.
              If you reword a choice, add its details again.
            </Trans>
          </p>
          {choices.map((choice) => (
            <div
              className='space-y-2 rounded-lg border border-gray-3 bg-surface p-3'
              key={choice}
            >
              <div className='text-12 font-semibold text-gray-12'>{choice}</div>
              <InputText
                aria-label={t`Tag for ${choice}`}
                placeholder={t`Short tag (optional)`}
                value={details[choice]?.tag || ''}
                onChange={(tag) => update(choice, { tag })}
              />
              <InputTextarea
                aria-label={t`Description for ${choice}`}
                minRows={2}
                placeholder={t`Description (optional)`}
                rows={2}
                value={details[choice]?.description || ''}
                onChange={(description) => update(choice, { description })}
              />
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

ChoiceCardSettings.displayName = 'ChoiceCardSettings'
export default ChoiceCardSettings
