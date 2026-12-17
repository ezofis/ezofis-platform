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
import {
  isSetupPromptAnswered,
  markSetupPromptAnswered,
  setupModeOf,
  shouldAskFirstSetup,
} from './firstSetup'
import {
  laterLandingPath,
  postponeFirstSetup,
  startFirstSetup,
} from './firstSetupActions'
import { flag, PENDING_SETUP_KEY, takePendingSetup } from './startInSandbox'
import useSandboxStore from './useSandboxStore'

/**
 * Sandbox, and an App with a sandbox (Sandbox picked at sign-up), shown to an admin: "Set up Accounts Payable in
 * your App / Sandbox?". Nothing is locked; either answer saves configuration 2. While the setup stays put off it asks
 * again on the next sign-in (once per sign-in), instead of opening the setup by itself. Esc or closing counts as Do it
 * later.
 */
const AppSetupPrompt = () => {
  const { t } = useLingui()
  const navigate = useNavigate()
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const status = useSandboxStore((s) => s.status)
  // Sign-in may still move to the Sandbox: ask only in the workspace that stays open.
  const routing = useSandboxStore((s) => s.routingSignIn || s.switching)
  const configuration = authUserStore((s) => s.session?.configuration)
  const role = authUserStore((s) => s.session?.role)
  const apStarted = useSetupStore((s) => s.isSetupStarted)
  const dmsStarted = useDmsSetupStore((s) => s.isSetupStarted)
  const [busy, setBusy] = useState<'later' | 'now' | null>(null)
  const tenantId = status?.tenantId
  const [answeredFor, setAnsweredFor] = useState<null | string>(null)
  const answeredThisSignIn =
    (Boolean(tenantId) && answeredFor === tenantId) ||
    isSetupPromptAnswered(tenantId)
  const markAnswered = () => {
    markSetupPromptAnswered(tenantId)
    setAnsweredFor(tenantId ?? null)
  }

  const visible =
    shouldAskFirstSetup({
      answeredThisSignIn,
      configuration,
      locked: status?.locked,
      mode: setupModeOf(status),
      role,
    }) &&
    !routing &&
    !isStaffPath(pathname) &&
    pathname !== '/upgrade' &&
    !apStarted &&
    !dmsStarted
  const inSandbox = status?.environment === 'sandbox'
  // The App's saved answer; in the Sandbox the choice carried over from sign-up when that is unknown.
  const chosen =
    status?.chosenSetup ?? (inSandbox ? flag.get(PENDING_SETUP_KEY) : null)
  const choice = chosen === 'dms' ? 'dms' : 'ap'

  const later = async () => {
    if (busy) return
    setBusy('later')
    takePendingSetup()
    const error = await postponeFirstSetup()
    setBusy(null)
    if (error) {
      showToast({ message: error, variant: 'error' })
      return
    }
    markAnswered()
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
    takePendingSetup()
    markAnswered()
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
          {inSandbox
            ? choice === 'dms'
              ? t`Set up document management in your Sandbox?`
              : t`Set up Accounts Payable in your Sandbox?`
            : choice === 'dms'
              ? t`Set up document management in your App?`
              : t`Set up Accounts Payable in your App?`}
        </h3>
        <p>
          {inSandbox
            ? choice === 'dms'
              ? t`Explore the Sandbox right away, or set up your first folder now.`
              : t`Explore the Sandbox right away, or set up Accounts Payable now with demo data or your own PO data.`
            : choice === 'dms'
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
