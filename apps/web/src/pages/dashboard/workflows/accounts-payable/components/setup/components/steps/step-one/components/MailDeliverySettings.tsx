import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { getWatchFoxTypes } from '@/api/v6/watchFox'
import InputSegmentedControl from '@/components/base/inputs/InputSegmentedControl'
import setupStore from '@/pages/dashboard/workflows/accounts-payable/stores/useSetupStore'
import { TypeChips } from '@/pages/workflows/components/settings/EmailWatchSection'

/**
 * Gmail / Outlook in the AP setup: the same two ways as the workflow's email node.
 * - "Connect directly": EZOFIS reads the mailbox through its own Google / Microsoft sign-in (Connect button).
 * - "Via WatchFox": WatchFox watches the mailbox and forwards matching emails. WatchFox belongs to a workflow, so the
 *   sign-in opens right after Activate creates the workflow; here the user only picks the email types.
 */
const MailDeliverySettings = () => {
  const { t } = useLingui()
  const emailSettings = setupStore((state) => state.emailSettings)
  const setEmailSettings = setupStore((state) => state.setEmailSettings)
  const via = emailSettings.via === 'watchfox' ? 'watchfox' : 'ezofis'
  const selectedTypes = emailSettings.watchTypes ?? []

  const { data: types = [] } = useQuery({
    enabled: via === 'watchfox',
    queryFn: getWatchFoxTypes,
    queryKey: ['watchfox', 'types'],
    staleTime: 5 * 60 * 1000,
  })

  const viaOptions = [
    { icon: 'lucide:plug', id: 'ezofis', name: t`Connect directly` },
    { icon: 'lucide:radar', id: 'watchfox', name: t`Via WatchFox` },
  ]

  const pickVia = (next: 'ezofis' | 'watchfox') => {
    const current = setupStore.getState().emailSettings
    if ((current.via ?? 'ezofis') === next) return
    setEmailSettings({
      ...current,
      account: '',
      connectorId: '',
      email: '',
      // WatchFox has nothing to sign in to yet: the step is done once a type is picked.
      isConnected: next === 'watchfox' && (current.watchTypes?.length ?? 0) > 0,
      isConnecting: false,
      via: next,
    })
  }

  const toggleType = (id: string) => {
    const current = setupStore.getState().emailSettings
    const now = current.watchTypes ?? []
    const next = now.includes(id)
      ? now.filter((item) => item !== id)
      : [...now, id]
    setEmailSettings({
      ...current,
      isConnected: next.length > 0,
      watchTypes: next,
    })
  }

  return (
    <div className='space-y-3'>
      <InputSegmentedControl
        label={t`How should invoice emails reach EZOFIS?`}
        options={viaOptions}
        value={viaOptions.find((option) => option.id === via) ?? viaOptions[0]}
        onChange={(option) => pickVia(option.id as 'ezofis' | 'watchfox')}
      />
      {via === 'watchfox' && (
        <div className='space-y-2'>
          <p className='text-sm text-gray-10'>
            {t`Pick the emails WatchFox should forward. You sign in to your mailbox through WatchFox right after you activate the workflow.`}
          </p>
          <TypeChips
            selected={selectedTypes}
            types={types}
            onToggle={toggleType}
          />
        </div>
      )}
    </div>
  )
}

MailDeliverySettings.displayName = 'MailDeliverySettings'
export default MailDeliverySettings
