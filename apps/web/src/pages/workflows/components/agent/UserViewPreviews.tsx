import type { Node } from '@xyflow/react'
import { useLingui } from '@lingui/react/macro'
import { useStore } from '@xyflow/react'
import { useState } from 'react'
import Badge from '@/components/base/Badge'
import InputSegmentedControl from '@/components/base/inputs/InputSegmentedControl'
import PanelCard from '../panel-shell/PanelCard'

/** "Who sees the reasons?" as its own preview (the AI agent step). */
export function ReasonsPreview() {
  const { t } = useLingui()
  return (
    <div className='flex flex-col gap-2 rounded-xl border border-dashed border-gold-7 p-1'>
      <div className='flex justify-end px-1 pt-1'>
        <Badge color='gold' label={t`Preview · sample data`} />
      </div>
      <ReasonsCard />
    </div>
  )
}

/**
 * "What business users see": a picture of the request page with this step's
 * tab and its card, as in the design. It follows the step's real "Show agent
 * on request page" switch and tab title; the values on the card are samples.
 */
export function RequestPagePicture({
  node,
  tabTitle,
}: {
  node: Node
  tabTitle: string
}) {
  const { t } = useLingui()
  const cardOn = useStore((state) => {
    const live = state.nodeLookup.get(node.id)
    return (live?.data ?? node.data)?.showInRequestPage !== false
  })
  return (
    <PanelCard
      description={t`What Verifiers and Approvers see when they open a request: the agent's answer, not its settings.`}
      icon='lucide:eye'
      title={t`What business users see`}
    >
      <div className='flex flex-col gap-2 rounded-lg border border-gray-3 bg-gray-1 p-3'>
        <div className='flex items-center gap-1'>
          <span className='rounded-md px-2 py-1 text-12 text-gray-10'>
            {t`Form`}
          </span>
          <span className='rounded-md px-2 py-1 text-12 text-gray-10'>
            {t`Attachments`}
          </span>
          <span className='rounded-md bg-surface px-2 py-1 text-12 font-medium text-primary-10 shadow-xs'>
            {tabTitle}
          </span>
          <span className='flex-1' />
          <Badge color='gold' label={t`Sample values`} />
        </div>
        {cardOn ? (
          <div className='animate-in fade-in flex flex-col gap-1.5 rounded-lg border border-gray-3 bg-surface p-3 duration-200'>
            <div className='flex items-center gap-2'>
              <Badge color='green' label={t`Matched`} />
              <span className='text-12 text-gray-10'>{t`Score 92`}</span>
              <span className='flex-1' />
              <span className='text-14 font-semibold text-gray-13'>
                $12,480.00
              </span>
            </div>
            <span className='text-13 text-gray-12'>
              {t`Invoice INV-2041 matches PO 4500-118 on all 6 lines.`}
            </span>
            <span className='text-12 text-gray-10'>
              {t`Payment terms are Net 30, as on the PO.`}
            </span>
          </div>
        ) : (
          <div className='rounded-lg border border-dashed border-gray-4 p-3 text-12 text-gray-10'>
            {t`No card. Users find the result in the ${tabTitle} tab only.`}
          </div>
        )}
      </div>
    </PanelCard>
  )
}

/** "Who sees the reasons?" card, without the preview frame. */
function ReasonsCard() {
  const { t } = useLingui()
  const [who, setWho] = useState('everyone')
  return (
    <PanelCard
      description={t`Reasons are the checks, what it matched and why. Everyone on the request always sees the outcome.`}
      icon='lucide:users'
      title={t`Who sees the reasons?`}
    >
      <InputSegmentedControl
        value={{ id: who, name: who }}
        options={[
          { id: 'everyone', name: t`Everyone on the request` },
          { id: 'reviewers', name: t`Only reviewers` },
        ]}
        onChange={(opt) => setWho(String(opt.id))}
      />
    </PanelCard>
  )
}
