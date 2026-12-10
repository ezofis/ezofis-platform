import type { Node } from '@xyflow/react'
import { useLingui } from '@lingui/react/macro'
import { useNodes, useReactFlow } from '@xyflow/react'
import { useMemo, useState } from 'react'
import type { Option } from '@/types/option'
import Badge from '@/components/base/Badge'
import Icon from '@/components/base/icon/Icon'
import InputCheckbox from '@/components/base/inputs/InputCheckbox'
import InputRadioGroup from '@/components/base/inputs/InputRadioGroup'
import InputSegmentedControl from '@/components/base/inputs/InputSegmentedControl'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputSelectMultiple from '@/components/base/inputs/InputSelectMultiple'
import InputSwitch from '@/components/base/inputs/InputSwitch'
import cn from '@/utils/cn'
import { useSamplePreviewOn } from '../../../stores/useSamplePreviewStore'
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
export default function ReprocessSection({
  bare = false,
  heading,
  node,
}: {
  /** Leave out the collapsible section around the settings. */
  bare?: boolean
  /** Title and line beside the switch, as in the design's End step. */
  heading?: { description: string; title: string }
  node: Node
}) {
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
  const audience: 'all' | 'stages' =
    settings.audience === 'stages' ? 'stages' : 'all'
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

  const designProps = {
    audience,
    isStageMissing,
    selectedAudienceStages,
    selectedStage,
    stageOptions,
    update,
    settings,
  }

  const body = (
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
  )

  if (bare) return <RestartDesignBody heading={heading} {...designProps} />

  return (
    <SettingsSection
      icon='lucide:rotate-ccw'
      isOpen={isOpen}
      title='Reprocess Request'
      variant='premium'
      onToggle={() => setIsOpen((open) => !open)}
    >
      {body}
    </SettingsSection>
  )
}

/** The tabbed panel's layout, as in the design: same settings, other words. */
function RestartDesignBody({
  audience,
  heading,
  isStageMissing,
  selectedAudienceStages,
  selectedStage,
  stageOptions,
  update,
  settings,
}: {
  audience: 'all' | 'stages'
  heading?: { description: string; title: string }
  isStageMissing: boolean
  selectedAudienceStages: Option[]
  selectedStage?: Option
  settings: ReprocessSettings
  stageOptions: Option[]
  update: (patch: Partial<ReprocessSettings>) => void
}) {
  const { t } = useLingui()
  const previewOn = useSamplePreviewOn()
  const [checks, setChecks] = useState<string[]>([])
  const scopeOptions = [
    { id: 'all', name: t`Everyone involved` },
    { id: 'stages', name: t`Only some steps` },
  ]
  const chosen = new Set(selectedAudienceStages.map((o) => String(o.id)))
  const startName =
    stageOptions.find((o) => o.name.endsWith(' (Start)'))?.name ??
    t`The start step`
  const toggleStage = (id: string) => {
    const next = chosen.has(id)
      ? [...chosen].filter((x) => x !== id)
      : [...chosen, id]
    update({ audienceStageIds: next })
  }
  const previewChecks = [
    { id: 'reason', label: t`Ask why they are restarting it` },
    { id: 'keep', label: t`Keep what was already filled in` },
  ]

  return (
    <div className='flex flex-col gap-3'>
      <div className='flex items-center justify-between gap-3'>
        {heading ? (
          <span className='flex min-w-0 flex-col gap-0.5'>
            <span className='text-14 font-semibold text-wf-ink'>
              {heading.title}
            </span>
            <span className='text-12 text-wf-body'>{heading.description}</span>
          </span>
        ) : (
          <span className='text-13 font-medium text-gray-13'>
            {t`Show the Re-initiate button`}
          </span>
        )}
        <InputSwitch
          aria-label={t`Let people restart a finished request`}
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
        // As in the design: the options sit under a divider, not in a box of their own.
        <div className='animate-in fade-in slide-in-from-top-1 flex flex-col gap-4 border-t border-wf-line pt-3.5 duration-200'>
          <div className='flex flex-col gap-2'>
            <span className='text-12 font-semibold text-wf-label'>
              {t`Who sees the button?`}
            </span>
            <InputSegmentedControl
              options={scopeOptions}
              shape='rounded'
              value={
                scopeOptions.find((o) => o.id === audience) ?? scopeOptions[0]
              }
              onChange={(o) =>
                update(
                  o.id === 'stages'
                    ? { audience: 'stages' }
                    : { audience: 'all', audienceStageIds: [] },
                )
              }
            />
            <span className='text-12 text-gray-10'>
              {audience === 'all'
                ? t`The requester, everyone assigned, group members and whoever acted on it.`
                : t`Only people who were assigned to or acted in these steps:`}
            </span>
            {audience === 'stages' && (
              <div className='flex flex-wrap gap-1.5'>
                {stageOptions.map((o) => {
                  const id = String(o.id)
                  const on = chosen.has(id)
                  return (
                    <button
                      aria-checked={on}
                      key={id}
                      role='checkbox'
                      type='button'
                      className={cn(
                        'flex h-[30px] items-center gap-1 rounded-full border-[1.5px] px-2.5 text-12 font-medium text-wf-ink transition-colors duration-150 active:scale-[0.97]',
                        on
                          ? 'border-wf-brand bg-wf-brand-tint'
                          : 'border-wf-input bg-surface hover:bg-gray-2',
                      )}
                      onClick={() => toggleStage(id)}
                    >
                      {on && <Icon className='size-3.5' name='lucide:check' />}
                      {o.name}
                    </button>
                  )
                })}
              </div>
            )}
            {audience === 'stages' && chosen.size === 0 && (
              <span className='text-12 text-red-10' role='alert'>
                {t`Pick at least one step, or nobody sees the button.`}
              </span>
            )}
          </div>

          <div className='flex flex-col gap-1.5'>
            <InputSelect
              label={t`Send it back to`}
              options={stageOptions}
              placeholder={startName}
              value={selectedStage ?? null}
              clearable
              searchable
              error={
                isStageMissing
                  ? t`This step is no longer in the workflow. Choose another one.`
                  : undefined
              }
              onChange={(option) =>
                update({ targetBlockId: option ? String(option.id) : null })
              }
            />
            <span className='flex items-center gap-1.5 text-12 text-wf-body'>
              <Icon
                className='size-3.5 shrink-0 text-wf-muted'
                name='lucide:inbox'
              />
              {selectedStage
                ? t`It lands in ${selectedStage.name}'s inbox again.`
                : t`It goes back to ${startName}, to be sent in again.`}
            </span>
          </div>

          {previewOn && (
            <div className='flex flex-col gap-2 rounded-lg border border-dashed border-gold-7 p-2.5'>
              <Badge
                className='self-start'
                color='gold'
                label={t`Preview · not saved`}
              />
              {previewChecks.map((c) => (
                <InputCheckbox
                  checked={checks.includes(c.id)}
                  key={c.id}
                  label={c.label}
                  onChange={() =>
                    setChecks((x) =>
                      x.includes(c.id)
                        ? x.filter((y) => y !== c.id)
                        : [...x, c.id],
                    )
                  }
                />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
