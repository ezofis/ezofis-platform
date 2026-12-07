import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import InputSelect from '@/components/base/inputs/InputSelect'
import { PreviewCard } from '../../agent/SamplePreviews'

/**
 * "Who owns requests that come by email?" from the Start step design. The
 * API has no setting for it yet, so this is a sample preview: nothing is saved.
 */
export default function EmailOwnerPreview() {
  const { t } = useLingui()
  const options = [
    { id: 'finance', name: t`Finance team (group)` },
    { id: 'procurement', name: t`Procurement (group)` },
    { id: 'person', name: t`A person…` },
  ]
  const [owner, setOwner] = useState(options[0])
  return (
    <PreviewCard
      description={t`They act as the requester: they see it in their requests and can restart it.`}
      icon='lucide:user-round-check'
      title={t`Who owns requests that come by email?`}
    >
      <InputSelect
        aria-label={t`Owner of emailed requests`}
        options={options}
        value={owner}
        onChange={(o) => o && setOwner(o as typeof owner)}
      />
    </PreviewCard>
  )
}
