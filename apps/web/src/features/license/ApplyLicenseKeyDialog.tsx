import { useLingui } from '@lingui/react/macro'
import { useEffect, useState } from 'react'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import Modal from '@/components/base/Modal'
import type { UpgradeResult } from './api'
import LicenseActivatedPopup from './LicenseActivatedPopup'
import useActivateLicense from './useActivateLicense'
import './license.css'

type Props = {
  /** Pre-filled activation code. */
  initialCode?: string
  opened: boolean
  onApplied?: (result: UpgradeResult) => void
  onClose: () => void
}

/**
 * "Apply license key" (Settings → License & Subscription): paste the activation code and activate it in one step.
 * On success the dialog closes and the "<Plan> plan is active!" celebration shows.
 */
const ApplyLicenseKeyDialog = ({
  initialCode,
  opened,
  onApplied,
  onClose,
}: Props) => {
  const { t } = useLingui()
  const [code, setCode] = useState(initialCode ?? '')
  const [done, setDone] = useState<null | UpgradeResult>(null)
  const activate = useActivateLicense((r) => {
    setDone(r)
    onApplied?.(r)
    close()
  })

  useEffect(() => {
    if (opened) setCode(initialCode ?? '')
  }, [opened, initialCode])

  function close() {
    activate.reset()
    onClose()
  }

  const submit = () => {
    if (code.trim() && !activate.isPending) activate.mutate(code)
  }
  const error = activate.errorText(
    t`This key could not be activated. Check the code and try again.`,
  )

  return (
    <>
      <Modal
        closeOnInteractOutside={!activate.isPending}
        opened={opened}
        width={520}
        onClose={close}
      >
        <div className='lic-upgrade lic-apply'>
          <div className='lic-apply-head'>
            <span className='lic-apply-ic'>
              <Icon name='lucide:key-round' />
            </span>
            <div>
              <h2>{t`Apply license key`}</h2>
              <p>{t`Paste the activation code you received from EZOFIS.`}</p>
            </div>
          </div>
          <label className='block space-y-1.5'>
            <span className='text-13 font-medium text-gray-12'>{t`Activation code`}</span>
            <input
              className='lic-code-input'
              placeholder='EZV6-XXXX-XXXX-XXXX-XXXX'
              spellCheck={false}
              value={code}
              autoFocus
              onChange={(e) => {
                setCode(e.target.value)
                activate.reset()
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') submit()
              }}
            />
          </label>
          <p className='lic-apply-note'>
            <Icon name='lucide:shield-check' />
            {t`Your data, users and settings are kept.`}
          </p>
          {error && <div className='lic-error'>{error}</div>}
          <div className='flex justify-end gap-2'>
            <Button
              disabled={activate.isPending}
              label={t`Cancel`}
              variant='outline'
              onClick={close}
            />
            <Button
              disabled={!code.trim()}
              icon='lucide:badge-check'
              label={t`Activate license`}
              loading={activate.isPending}
              onClick={submit}
            />
          </div>
        </div>
      </Modal>
      <LicenseActivatedPopup result={done} onContinue={() => setDone(null)} />
    </>
  )
}

export default ApplyLicenseKeyDialog
