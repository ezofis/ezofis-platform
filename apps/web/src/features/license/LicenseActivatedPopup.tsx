import { useLingui } from '@lingui/react/macro'
import SuccessCelebration from '@/pages/dashboard/workflows/accounts-payable/components/setup/components/steps/step-four/components/SuccessCelebration'
import type { UpgradeResult } from './api'

type Props = {
  result: null | Pick<UpgradeResult, 'license'>
  onContinue: () => void
}

/** "Business plan is active!" — the same celebration popup as "Accounts Payable Setup Completed!". */
const LicenseActivatedPopup = ({ result, onContinue }: Props) => {
  const { t } = useLingui()
  if (!result) return null
  const { canCreateSandbox, maxUsers, planName } = result.license
  const description = canCreateSandbox
    ? t`${maxUsers} users. Your workspace, data and settings are kept and everything is unlocked.\nYou can now create a sandbox to test changes safely.`
    : t`${maxUsers} users. Your workspace, data and settings are kept and everything is unlocked.`

  return (
    <SuccessCelebration
      buttonIcon='lucide:arrow-right'
      buttonLabel={t`Continue to workspace`}
      description={description}
      title={t`${planName} plan is active!`}
      onClose={onContinue}
      onCreateRequest={onContinue}
    />
  )
}

export default LicenseActivatedPopup
