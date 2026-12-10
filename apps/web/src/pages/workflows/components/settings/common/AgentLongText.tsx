import { useLingui } from '@lingui/react/macro'
import { type ComponentProps, useState } from 'react'
import Button from '@/components/base/button/Button'
import InputTextarea from '@/components/base/inputs/InputTextarea'
import Modal from '@/components/base/Modal'

/** A long text field that can also be opened in a large editor. */
export default function AgentLongText({
  title,
  ...props
}: ComponentProps<typeof InputTextarea> & { title: string }) {
  const { t } = useLingui()
  const [large, setLarge] = useState(false)
  return (
    <div className='space-y-1'>
      <InputTextarea {...props} />
      <div className='flex justify-end'>
        <Button
          color='gray'
          disabled={props.disabled}
          icon='lucide:maximize-2'
          label={t`Open larger editor`}
          size='xs'
          variant='ghost'
          onClick={() => setLarge(true)}
        />
      </div>
      <Modal opened={large} width={1000} onClose={() => setLarge(false)}>
        <div className='space-y-3 p-5'>
          <div className='text-15 font-medium text-gray-12'>{title}</div>
          <textarea
            aria-label={t`${title} (large editor)`}
            autoFocus
            className='h-[65vh] w-full resize-none rounded-lg border border-gray-4 p-3 text-14 leading-6 text-gray-12 outline-none focus:border-primary-8'
            value={props.value}
            onChange={(e) => props.onChange(e.target.value)}
          />
          <div className='flex justify-end'>
            <Button label={t`Done`} size='sm' onClick={() => setLarge(false)} />
          </div>
        </div>
      </Modal>
    </div>
  )
}
