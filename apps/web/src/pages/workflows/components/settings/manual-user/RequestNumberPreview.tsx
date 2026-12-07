import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import Badge from '@/components/base/Badge'
import InputText from '@/components/base/inputs/InputText'
import PanelCard from '../../panel-shell/PanelCard'

/** Next number for a pattern such as INV-{year}-{0001}: the year and a padded counter. */
const previewRequestNumber = (pattern: string, next: number) =>
  pattern
    .replace(/\{year\}/gi, String(new Date().getFullYear()))
    .replace(/\{(0+1)\}/g, (_, digits: string) =>
      String(next).padStart(digits.length, '0'),
    )

/**
 * The design's "Request number" card. Request numbers aren't set on the
 * workflow yet, so this is a preview: the pattern isn't saved.
 */
export default function RequestNumberPreview() {
  const { t } = useLingui()
  const [pattern, setPattern] = useState('INV-{year}-{0001}')
  const nextNumber = previewRequestNumber(pattern, 142)
  // Kept out of the message text: braces are placeholders there.
  const yearToken = '{year}'
  const counterToken = '{0001}'
  return (
    <div className='flex flex-col gap-2 rounded-xl border border-dashed border-gold-7 p-1'>
      <div className='flex justify-end px-1 pt-1'>
        <Badge color='gold' label={t`Preview · not saved`} />
      </div>
      <PanelCard
        description={t`Use ${yearToken} for the year and ${counterToken} for a counter.`}
        icon='lucide:hash'
        title={t`Request number`}
      >
        <InputText
          aria-label={t`Request number pattern`}
          value={pattern}
          onChange={(value) => setPattern(value)}
        />
        <span className='text-12 text-gray-10'>
          {t`Next request: ${nextNumber}`}
        </span>
      </PanelCard>
    </div>
  )
}
