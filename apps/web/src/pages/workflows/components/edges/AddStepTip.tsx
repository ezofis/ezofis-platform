import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import Button from '@/components/base/button/Button'

const SEEN_KEY = 'wf-builder:add-step-tip-seen'

const wasSeen = () => {
  try {
    return window.localStorage.getItem(SEEN_KEY) === '1'
  } catch {
    return false
  }
}

/**
 * A one-time tip beside the first "+" on the canvas, as in the design: how to
 * add a step. "Got it" hides it for good on this browser.
 */
export default function AddStepTip() {
  const { t } = useLingui()
  const [hidden, setHidden] = useState(wasSeen)
  if (hidden) return null

  const dismiss = () => {
    try {
      window.localStorage.setItem(SEEN_KEY, '1')
    } catch {
      // Storage blocked: hide it for this visit only.
    }
    setHidden(true)
  }

  return (
    <div
      className='animate-in fade-in slide-in-from-left-1 absolute top-1/2 left-full ml-3 flex w-[250px] -translate-y-1/2 flex-col gap-1.5 rounded-xl border border-wf-brand/25 bg-wf-selected p-3.5 shadow-lg duration-300'
      role='note'
    >
      <span
        aria-hidden='true'
        className='absolute top-1/2 -left-1.5 size-3 -translate-y-1/2 rotate-45 border-b border-l border-wf-brand/25 bg-wf-selected'
      />
      <span className='font-poppins text-15 font-semibold text-wf-brand-deep'>
        {t`Add the next step here`}
      </span>
      <span className='text-13 leading-normal text-wf-body'>
        {t`Click + under any step to add one after it. Pick a type, like Human task, AI agent or Data sync.`}
      </span>
      <Button
        className='mt-1 self-end'
        color='primary'
        size='sm'
        onClick={(e) => {
          e.stopPropagation()
          dismiss()
        }}
      >
        {t`Got it`}
      </Button>
    </div>
  )
}
