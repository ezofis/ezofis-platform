import type { Node } from '@xyflow/react'
import { useNodes, useReactFlow } from '@xyflow/react'
import { useMemo, useState } from 'react'
import InputRadioGroup from '@/components/base/inputs/InputRadioGroup'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputSelectMultiple from '@/components/base/inputs/InputSelectMultiple'
import InputSwitch from '@/components/base/inputs/InputSwitch'
import {
  getReprocessStageOptions,
  REPROCESS_AUDIENCE_OPTIONS,
  type ReprocessSettings,
} from '../../../utils/reprocess'
import SettingsSection from './SettingsSection'

/**
 * End block: lets a finished request be sent back through the workflow, from a
 * chosen stage or the start block. Saved on `node.data.reprocess`.
 */
export default function ReprocessSection({ node }: { node: Node }) {
  const { setNodes } = useReactFlow()
  const liveNodes = useNodes()
  const currentNode = liveNodes.find((n) => n.id === node.id) || node
  const [isOpen, setIsOpen] = useState(false)
  const settings: ReprocessSettings = (currentNode.data as any)?.reprocess || {
    enabled: false,
    targetBlockId: null,
  }

  const stageOptions = useMemo(
    () => getReprocessStageOptions(liveNodes as any),
    [liveNodes],
  )
  const selectedStage = stageOptions.find(
    (option) => option.id === settings.targetBlockId,
  )
  const isStageMissing = Boolean(settings.targetBlockId) && !selectedStage
  const audience = settings.audience === 'stages' ? 'stages' : 'all'
  // Same list as Restart From (End blocks left out, the start block marked).
  // Stages removed from the canvas drop out of the selection.
  const selectedAudienceStages = stageOptions.filter((option) =>
    (settings.audienceStageIds || []).includes(String(option.id)),
  )

  const update = (patch: Partial<ReprocessSettings>) =>
    setNodes((nodes) =>
      nodes.map((n) =>
        n.id === node.id
          ? { ...n, data: { ...n.data, reprocess: { ...settings, ...patch } } }
          : n,
      ),
    )

  return (
    <SettingsSection
      icon='lucide:rotate-ccw'
      isOpen={isOpen}
      title='Reprocess Request'
      variant='premium'
      onToggle={() => setIsOpen((open) => !open)}
    >
      <div className='space-y-3 rounded-xl bg-surface p-4 shadow-sm'>
        <div className='flex items-center justify-between gap-3'>
          <div className='flex flex-col space-y-1'>
            <span className='text-13 font-medium text-gray-12'>
              Allow Re-initiate
            </span>
            <span className='text-11 leading-tight text-gray-9'>
              Show a Re-initiate button on finished requests
            </span>
          </div>
          <InputSwitch
            checked={settings.enabled}
            onChange={(checked) =>
              update(
                checked
                  ? { enabled: true }
                  : { enabled: false, targetBlockId: null },
              )
            }
          />
        </div>

        {settings.enabled && (
          <InputRadioGroup
            label='Show Re-initiate To'
            optionsPerLine={2}
            description={
              audience === 'all'
                ? 'Everyone involved in any stage: the initiator, assigned users and group members, and whoever actioned it'
                : 'Only users involved in the stages chosen below (assigned, group member or actioned)'
            }
            options={REPROCESS_AUDIENCE_OPTIONS.map((option, index) => ({
              id: index + 1,
              name: option.name,
            }))}
            value={
              REPROCESS_AUDIENCE_OPTIONS.findIndex(
                (option) => option.id === audience,
              ) + 1
            }
            onChange={(value) =>
              update(
                REPROCESS_AUDIENCE_OPTIONS[value - 1]?.id === 'stages'
                  ? { audience: 'stages' }
                  : { audience: 'all', audienceStageIds: [] },
              )
            }
          />
        )}

        {settings.enabled && audience === 'stages' && (
          <InputSelectMultiple
            label='Stages'
            options={stageOptions}
            placeholder='Select stages...'
            value={selectedAudienceStages}
            clearable
            required
            searchable
            error={
              selectedAudienceStages.length === 0
                ? 'Choose at least one stage, or nobody sees the Re-initiate button.'
                : undefined
            }
            onChange={(options) =>
              update({
                audienceStageIds: options.map((option) => String(option.id)),
              })
            }
          />
        )}

        {settings.enabled && (
          <InputSelect
            description='Leave empty to restart from the start block'
            label='Restart From'
            options={stageOptions}
            placeholder='Start block'
            value={selectedStage ?? null}
            clearable
            searchable
            error={
              isStageMissing
                ? 'This stage is no longer in the workflow. Choose another one.'
                : undefined
            }
            onChange={(option) =>
              update({ targetBlockId: option ? String(option.id) : null })
            }
          />
        )}
      </div>
    </SettingsSection>
  )
}
