import { useLingui } from '@lingui/react/macro'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import Modal from '@/components/base/Modal'
import useSandboxStore from '@/features/sandbox/useSandboxStore'
import useCreditsExhaustedStore from './creditsExhausted'

/** App-wide dialog for 402 credits_exhausted: uploads, workflow starts and AI actions are blocked at 0 credits. */
export default function CreditsExhaustedDialog() {
  const { t } = useLingui()
  const message = useCreditsExhaustedStore((s) => s.message)
  const close = useCreditsExhaustedStore((s) => s.close)

  return (
    <Modal opened={message !== null} width={440} onClose={close}>
      <div className='p-5'>
        <div className='flex items-start gap-3'>
          <div className='flex size-10 shrink-0 items-center justify-center rounded-full bg-orange-2 text-orange-11'>
            <Icon className='size-5' name='lucide:coins' />
          </div>
          <div className='min-w-0 flex-1'>
            <h3 className='text-15 font-semibold text-gray-13'>
              {t`You're out of credits`}
            </h3>
            <p className='mt-1.5 text-13 leading-relaxed text-gray-11'>
              {message ||
                t`Your workspace has used all its AI credits for this month. Upgrade or add credits to upload files, start workflows or use AI.`}
            </p>
            <p className='mt-2 text-12 text-gray-10'>
              {t`You can still open, search and download everything. Requests already running will finish.`}
            </p>
          </div>
        </div>

        <div className='mt-5 flex justify-end gap-2'>
          <Button
            color='gray'
            label={t`Close`}
            variant='outline'
            onClick={close}
          />
          <Button
            color='primary'
            label={t`Upgrade or add credits`}
            onClick={() => {
              close()
              useSandboxStore.getState().openUpgrade()
            }}
          />
        </div>
      </div>
    </Modal>
  )
}
