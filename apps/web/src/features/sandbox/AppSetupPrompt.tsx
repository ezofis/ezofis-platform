import { useLingui } from '@lingui/react/macro'
import { useNavigate, useRouterState } from '@tanstack/react-router'
import { useState } from 'react'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import Modal from '@/components/base/Modal'
import showToast from '@/components/base/toast/showToast'
import useSetupStore from '@/pages/dashboard/workflows/accounts-payable/stores/useSetupStore'
import useDmsSetupStore from '@/pages/dashboard/workflows/document-repository/stores/useDmsSetupStore'
import authUserStore from '@/stores/authUserStore'
import { isStaffPath } from '@/utils/staffRoutes'
import { setupModeOf, shouldAskFirstSetup } from './firstSetup'
import {
  laterLandingPath,
  postponeFirstSetup,
  startFirstSetup,
} from './firstSetupActions'
import useSandboxStore from './useSandboxStore'

/**
 * App with a sandbox only (Sandbox picked at sign-up), shown once to an admin: "Set up Accounts Payable in your App?". Nothing is locked; either answer saves
 * configuration 2, so it never comes back. Esc or closing counts as Do it later.
 */
const AppSetupPrompt = () => {
  const { t } = useLingui()
  const navigate = useNavigate()
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const status = useSandboxStore((s) => s.status)
  const configuration = authUserStore((s) => s.session?.configuration)
  const role = authUserStore((s) => s.session?.role)
  const apStarted = useSetupStore((s) => s.isSetupStarted)
  const dmsStarted = useDmsSetupStore((s) => s.isSetupStarted)
  const [busy, setBusy] = useState<'later' | 'now' | null>(null)

  const visible =
    shouldAskFirstSetup({
      configuration,
      locked: status?.locked,
      mode: setupModeOf(status),
      role,
    }) &&
    !isStaffPath(pathname) &&
    pathname !== '/upgrade' &&
    !apStarted &&
    !dmsStarted
  const choice = status?.chosenSetup === 'dms' ? 'dms' : 'ap'

  const later = async () => {
    if (busy) return
    setBusy('later')
    const error = await postponeFirstSetup()
    setBusy(null)
    if (error) {
      showToast({ message: error, variant: 'error' })
      return
    }
    showToast({
      message:
        choice === 'dms'
          ? t`You can set up document management anytime from Folders.`
          : t`You can set up Accounts Payable anytime from Setup guide.`,
      variant: 'success',
    })
    void navigate({ to: laterLandingPath(choice) })
  }

  const now = async () => {
    if (busy) return
    setBusy('now')
    await startFirstSetup(choice, navigate)
    setBusy(null)
  }

  return (
    <Modal opened={visible} width={540} onClose={() => void later()}>
      <div className='sbx-fcard sbx-confirm sbx-prompt'>
        <div className='sbx-confirm-ic'>
          <Icon
            className='size-8'
            name={
              choice === 'dms' ? 'lucide:folder-cog' : 'tabler:file-invoice'
            }
          />
        </div>
        <h3>
          {choice === 'dms'
            ? t`Set up document management in your App?`
            : t`Set up Accounts Payable in your App?`}
        </h3>
        <p>
          {choice === 'dms'
            ? t`Start using EZOFIS right away, or set up your first folder now.`
            : t`Start using EZOFIS right away, or set up Accounts Payable now with your own invoices and PO data.`}
        </p>
        <div className='sbx-confirm-acts'>
          <Button
            className='justify-center'
            color='gray'
            disabled={busy === 'now'}
            label={t`Do it later`}
            loading={busy === 'later'}
            size='xl'
            variant='outline'
            onClick={() => void later()}
          />
          <Button
            className='justify-center'
            disabled={busy === 'later'}
            label={t`Set up now`}
            loading={busy === 'now'}
            size='xl'
            suffixIcon='lucide:arrow-right'
            onClick={() => void now()}
          />
        </div>
        <p className='sbx-prompt-note'>
          <Icon className='size-3.5' name='lucide:clock' />
          {t`You can always do it later.`}
        </p>
      </div>
    </Modal>
  )
}

export default AppSetupPrompt
