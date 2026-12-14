import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'

/**
 * Phone only: covers a builder that needs a wider screen. The builder stays mounted underneath, so nothing is lost when
 * the phone is turned, and the reader can still carry on.
 */
export default function LargerScreenNotice() {
  const { t } = useLingui()
  const [dismissed, setDismissed] = useState(false)
  if (dismissed) return null

  return (
    <div className='fixed inset-0 z-[1000] flex flex-col items-center justify-center gap-3 bg-surface p-6 text-center md:hidden'>
      <Icon className='size-10 text-primary-9' name='tabler:device-desktop' />
      <h2 className='text-16 font-semibold text-gray-13'>
        {t`Please use a larger screen`}
      </h2>
      <p className='max-w-72 text-13 text-gray-11'>
        {t`The builder needs more room. Open it on a tablet, laptop or PC.`}
      </p>
      <div className='flex gap-2'>
        <Button
          color='gray'
          label={t`Go back`}
          size='sm'
          variant='outline'
          onClick={() => window.history.back()}
        />
        <Button
          label={t`Continue anyway`}
          size='sm'
          variant='solid'
          onClick={() => setDismissed(true)}
        />
      </div>
    </div>
  )
}
