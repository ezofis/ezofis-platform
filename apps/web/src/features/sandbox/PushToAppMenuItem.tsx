import { useLingui } from '@lingui/react/macro'
import { useEffect } from 'react'
import MenuItem from '@/components/base/menu/MenuItem'
import type { PushKind } from './api'
import useSandboxStore from './useSandboxStore'

type Props = { id: string; kind: PushKind; name: string }

/**
 * Row ⋯ menu in a sandbox that has an App: "Push to App" when the item is new or changed since it was moved,
 * "Moved to App" (disabled) when App already has the same setup.
 */
const PushToAppMenuItem = ({ id, kind, name }: Props) => {
  const { t } = useLingui()
  const status = useSandboxStore((s) => s.status)
  const setPushTarget = useSandboxStore((s) => s.setPushTarget)
  const loadItemStates = useSandboxStore((s) => s.loadItemStates)
  const state = useSandboxStore((s) => s.itemStates[kind]?.[id.toLowerCase()])
  const paired = status?.environment === 'sandbox' && !!status.pairedTenantId

  useEffect(() => {
    // Menu items mount when the ⋯ menu opens: re-check so edits made in the sandbox show up.
    if (paired) void loadItemStates(kind, true)
  }, [paired, kind, loadItemStates])

  if (!paired) return null
  if (state === 'same')
    return (
      <MenuItem
        icon='lucide:circle-check'
        iconClass='text-[var(--lv)]'
        label={t`Moved to App`}
        disabled
      />
    )
  return (
    <MenuItem
      icon='lucide:upload'
      iconClass='text-[var(--sb)]'
      label={
        state === 'new'
          ? t`Push to App (new)`
          : state === 'changed'
            ? t`Push to App (changed)`
            : t`Push to App`
      }
      onClick={() => setPushTarget({ id, kind, name })}
    />
  )
}

export default PushToAppMenuItem
