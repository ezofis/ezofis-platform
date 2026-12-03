import { useLingui } from '@lingui/react/macro'
import { useNavigate } from '@tanstack/react-router'
import { useState } from 'react'
import type {
  ButtonColor,
  ButtonSize,
  ButtonVariant,
} from '@/components/base/button/types'
import Button from '@/components/base/button/Button'
import type { SetupChoice } from './startInSandbox'
import { startFirstSetup } from './firstSetupActions'

type Props = {
  color?: ButtonColor
  size?: ButtonSize
  variant?: ButtonVariant
}

const SetupButton = ({
  choice,
  color = 'gray',
  icon,
  label,
  size = 'md',
  variant = 'outline',
}: Props & { choice: SetupChoice; icon: string; label: string }) => {
  const navigate = useNavigate()
  const [busy, setBusy] = useState(false)
  const start = async () => {
    setBusy(true)
    await startFirstSetup(choice, navigate)
    setBusy(false)
  }
  return (
    <Button
      color={color}
      icon={icon}
      label={label}
      loading={busy}
      size={size}
      variant={variant}
      onClick={() => void start()}
    />
  )
}

/** App only: starts the Accounts Payable setup wizard (the sidebar stays open). */
const ApSetupButton = (props: Props) => {
  const { t } = useLingui()
  return (
    <SetupButton
      {...props}
      choice='ap'
      icon='tabler:file-invoice'
      label={t`Set up Accounts Payable`}
    />
  )
}

/** App only: starts the DMS folder setup. */
export const DmsSetupButton = (props: Props) => {
  const { t } = useLingui()
  return (
    <SetupButton
      {...props}
      choice='dms'
      icon='lucide:folder-cog'
      label={t`Set up DMS`}
    />
  )
}

export default ApSetupButton
