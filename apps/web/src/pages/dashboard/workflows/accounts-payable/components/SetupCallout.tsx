import { Trans, useLingui } from '@lingui/react/macro'
import { useNavigate } from '@tanstack/react-router'
import { useState } from 'react'
import IconButton from '@/components/base/button/IconButton'
import Icon from '@/components/base/icon/Icon'
import { AnimateFadeIn } from '@/components/common/animations'
import { useApSetupCheck } from '@/features/sandbox/apSetupCheck'
import { isSetupPostponed } from '@/features/sandbox/firstSetup'
import {
  startFirstSetup,
  useApSetupOffer,
} from '@/features/sandbox/firstSetupActions'
import authUserStore from '@/stores/authUserStore'
import setupStore from '../stores/useSetupStore'

const hiddenKey = (tenantId?: string, userId?: number | string) =>
  `ezofis.apCalloutHidden:${tenantId}:${userId}`

const readHidden = (key: string) => {
  try {
    return localStorage.getItem(key) === '1'
  } catch {
    return false
  }
}

/** App only: "Accounts Payable isn't set up in this App yet" strip on the dashboard, once the setup is put off. */
const SetupCallout = () => {
  const { t } = useLingui()
  const navigate = useNavigate()
  const isSetupStarted = setupStore((state) => state.isSetupStarted)
  const offer = useApSetupOffer()
  // Not when AP or a DMS folder already exists here (the setup stays in the menus).
  const apCheck = useApSetupCheck()
  const configuration = authUserStore((s) => s.session?.configuration)
  const tenantId = authUserStore((s) => s.session?.tenantId)
  const userId = authUserStore((s) => s.session?.id)
  const key = hiddenKey(tenantId, userId)
  const [hiddenFor, setHiddenFor] = useState<string[]>([])
  const hidden = hiddenFor.includes(key) || readHidden(key)

  const hide = () => {
    try {
      localStorage.setItem(key, '1')
    } catch {
      // private mode: hidden until reload
    }
    setHiddenFor((h) => [...h, key])
  }

  if (
    !offer ||
    !isSetupPostponed(configuration) ||
    isSetupStarted ||
    hidden ||
    apCheck.configured
  )
    return null

  return (
    <AnimateFadeIn delay={0.15}>
      <div className='flex flex-wrap items-center gap-2 border-b border-gray-3 bg-primary-2 px-4 py-3'>
        <Icon className='text-primary-11' name='tabler:file-invoice' />
        <div className='font-medium'>
          <Trans>Accounts Payable isn't set up in this App yet.</Trans>
        </div>
        <button
          className='flex cursor-pointer items-center gap-1 text-primary-11 transition-colors hover:text-primary-10 active:text-primary-12'
          type='button'
          onClick={() => void startFirstSetup('ap', navigate)}
        >
          <span className='font-medium'>
            <Trans>Get Started</Trans>
          </span>
          <Icon name='tabler:arrow-right' />
        </button>
        <div className='ml-auto'>
          <IconButton
            ariaLabel={t`Hide`}
            color='gray'
            icon='lucide:x'
            size='sm'
            tooltip={t`Hide`}
            variant='ghost'
            onClick={hide}
          />
        </div>
      </div>
    </AnimateFadeIn>
  )
}

SetupCallout.displayName = 'SetupCallout'
export default SetupCallout
