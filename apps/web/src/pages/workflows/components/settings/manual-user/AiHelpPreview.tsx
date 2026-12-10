import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import Badge from '@/components/base/Badge'
import InputSwitch from '@/components/base/inputs/InputSwitch'
import AiBrandIcon from '@/components/common/AiBrandIcon'
import PanelCard from '../../panel-shell/PanelCard'

/**
 * "How should the request look to them? AI help" from the design. EZOFIS AI
 * isn't connected to the request page yet, so this is a preview: the
 * switches aren't saved.
 */
export default function AiHelpPreview() {
  const { t } = useLingui()
  const options = [
    {
      desc: t`A short summary at the top: who, what, how much.`,
      id: 'summary',
      label: t`Summarise the request`,
    },
    {
      desc: t`Highlights amounts, vendors or dates that don't match.`,
      id: 'precheck',
      label: t`Check the invoice against the PO`,
    },
    {
      desc: t`Recommends a button with the reason. The person still decides.`,
      id: 'suggest',
      label: t`Suggest a decision`,
    },
  ]
  const [on, setOn] = useState<string[]>(['summary'])
  return (
    <div className='flex flex-col gap-2 rounded-xl border border-dashed border-gold-7 p-1'>
      <div className='flex justify-end px-1 pt-1'>
        <Badge color='gold' label={t`Preview · not saved`} />
      </div>
      <PanelCard
        description={t`EZOFIS AI can do the reading for them. They still make the decision.`}
        title={t`How should the request look to them?`}
      >
        <div className='flex flex-col divide-y divide-gray-3'>
          {options.map((o) => (
            <div className='flex items-center gap-3 py-2.5' key={o.id}>
              <AiBrandIcon className='size-4 shrink-0' />
              <div className='flex min-w-0 flex-1 flex-col'>
                <span className='text-13 font-medium text-gray-13'>
                  {o.label}
                </span>
                <span className='text-12 text-gray-10'>{o.desc}</span>
              </div>
              <InputSwitch
                aria-label={o.label}
                checked={on.includes(o.id)}
                onChange={() =>
                  setOn((x) =>
                    x.includes(o.id)
                      ? x.filter((y) => y !== o.id)
                      : [...x, o.id],
                  )
                }
              />
            </div>
          ))}
        </div>
      </PanelCard>
    </div>
  )
}
