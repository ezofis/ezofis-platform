import { useLingui } from '@lingui/react/macro'
import { useContext, useState } from 'react'
import Button from '@/components/base/button/Button'
import InputTextarea from '@/components/base/inputs/InputTextarea'
import AiBrandIcon from '@/components/common/AiBrandIcon'
import {
  estimateTokens,
  INSTRUCTION_WARN_TOKENS,
  NOTE_LIMIT,
} from '../../../utils/agentDraftModel'
import showNotConnected from '../../ask-ai/showNotConnected'
import PanelCard from '../../panel-shell/PanelCard'
import StepTag from '../../panel-shell/StepTag'
import AgentLongText from './AgentLongText'
import AgentTextDiff from './AgentTextDiff'
import SettingCard from './SettingCard'
import SettingsSection, { SectionsFlat } from './SettingsSection'

interface Props {
  /** The agent's instruction text (shared by every workflow of the tenant). */
  instructions: string
  /** Note kept on this node only. */
  note: string
  /** Start expanded (the Agents module's Instructions tab has nothing else to show). */
  defaultOpen?: boolean
  /** Why editing is off (loading, no agent chosen, or API not ready). */
  disabledReason?: string
  /** `disabledReason` is a failed load: shown as an error and the editor is hidden. */
  failed?: boolean
  /** Show the per-node note. Off outside a workflow step, where there is no node. */
  showNote?: boolean
  /** Model rewrite; undefined means the service does not offer it yet. */
  improve?: (text: string) => Promise<string>
  onInstructions: (value: string) => void
  onNote: (value: string) => void
}

export default function AgentInstructionSection({
  defaultOpen = false,
  disabledReason,
  failed,
  improve,
  instructions,
  note,
  showNote = true,
  onInstructions,
  onNote,
}: Props) {
  const { t } = useLingui()
  const [isOpen, setIsOpen] = useState(defaultOpen)
  const [busy, setBusy] = useState(false)
  const [improveFailed, setImproveFailed] = useState(false)
  const [proposal, setProposal] = useState<string | null>(null)
  const tokens = estimateTokens(instructions)
  const chars = instructions.length
  const tooLong = tokens > INSTRUCTION_WARN_TOKENS
  const canImprove = !disabledReason && Boolean(instructions.trim())

  const runImprove = async () => {
    // No rewrite service yet: the button is UI only, like the other AI buttons.
    if (!improve) {
      showNotConnected()
      return
    }
    setBusy(true)
    setImproveFailed(false)
    try {
      setProposal(await improve(instructions))
    } catch {
      setImproveFailed(true)
    } finally {
      setBusy(false)
    }
  }

  const flat = useContext(SectionsFlat)
  const [editing, setEditing] = useState<string | null>(null)
  const [startText] = useState(instructions)
  const edited = instructions !== startText

  if (flat) {
    const improveRow = (
      <>
        {improveFailed ? (
          <p className='text-12 text-wf-error' role='alert'>
            {t`Could not improve the instructions. Try again later.`}
          </p>
        ) : null}
        {proposal !== null ? (
          <div className='flex flex-col gap-2' data-testid='agent-improve-diff'>
            <span className='text-12 font-semibold text-wf-label'>
              {t`Suggested changes`}
            </span>
            <AgentTextDiff after={proposal} before={instructions} />
            <div className='flex gap-2'>
              <Button
                label={t`Accept`}
                size='sm'
                onClick={() => {
                  onInstructions(proposal)
                  setProposal(null)
                }}
              />
              <Button
                color='gray'
                label={t`Reject`}
                size='sm'
                variant='outline'
                onClick={() => setProposal(null)}
              />
            </div>
          </div>
        ) : null}
      </>
    )
    return (
      <div className='flex flex-col gap-4' data-testid='agent-instruction'>
        <PanelCard
          hint={t`The agent's instructions: its role, the steps to follow, the output it must return and what to do when unsure. They belong to the agent, so they apply in every workflow that uses it.`}
          title={t`Instructions`}
          action={
            <div className='flex items-center gap-1.5'>
              {edited ? <StepTag color='brand'>{t`Edited`}</StepTag> : null}
              {editing === null && !disabledReason ? (
                <Button
                  color='gray'
                  label={t`Edit`}
                  size='sm'
                  variant='outline'
                  onClick={() => setEditing(instructions)}
                />
              ) : null}
            </div>
          }
        >
          {disabledReason ? (
            <p
              data-testid={failed ? 'agent-section-error' : undefined}
              role={failed ? 'alert' : undefined}
              className={
                failed
                  ? 'rounded-lg bg-wf-error-bg px-3 py-2 text-12 text-wf-error'
                  : 'text-12 text-wf-muted'
              }
            >
              {disabledReason}
            </p>
          ) : editing === null ? (
            <div className='max-h-[168px] overflow-auto rounded-[10px] border border-wf-line bg-wf-surface px-3 py-2.5 font-mono text-12 leading-relaxed whitespace-pre-wrap text-wf-ink'>
              {instructions.trim() ? (
                instructions
              ) : (
                <span className='font-sans text-wf-muted'>
                  {t`No instructions yet. Click Edit to write them.`}
                </span>
              )}
            </div>
          ) : (
            <div className='flex flex-col gap-2'>
              <AgentLongText
                aria-label={t`Instructions`}
                maxRows={24}
                minRows={8}
                resize='vertical'
                title={t`Instructions`}
                value={instructions}
                autosize
                onChange={onInstructions}
              />
              <div className='flex items-center gap-2'>
                {improve ? (
                  <Button
                    className='border-wf-brand/30 bg-wf-brand-tint text-wf-brand-deep hover:bg-wf-brand-tint'
                    disabled={!canImprove || busy}
                    label={busy ? t`Improving...` : t`Improve with AI`}
                    leftSection={<AiBrandIcon className='size-3.5' />}
                    size='sm'
                    variant='outline'
                    onClick={runImprove}
                  />
                ) : null}
                <span className='flex-1' />
                <Button
                  color='gray'
                  label={t`Cancel`}
                  size='sm'
                  variant='ghost'
                  onClick={() => {
                    onInstructions(editing)
                    setEditing(null)
                  }}
                />
                <Button
                  label={t`Done`}
                  size='sm'
                  onClick={() => setEditing(null)}
                />
              </div>
              <span
                data-testid='agent-instruction-size'
                className={
                  tooLong ? 'text-12 text-wf-warning' : 'text-12 text-wf-muted'
                }
              >
                {t`About ${tokens} tokens, ${chars} characters`}
                {tooLong
                  ? ` — ${t`long, consider moving detail into a skill`}`
                  : ''}
              </span>
            </div>
          )}
          {improveRow}
        </PanelCard>

        {showNote ? (
          <PanelCard
            description={t`Added after the agent's instructions, only in this workflow.`}
            hint={t`Use it for what only this workflow needs. The instructions above apply to every workflow that uses this agent.`}
            title={t`Note for this step`}
          >
            <InputTextarea
              aria-label={t`Note for this node`}
              maxLength={NOTE_LIMIT}
              placeholder={t`e.g. Invoices from Acme always come in two pages.`}
              rows={3}
              value={note}
              onChange={onNote}
            />
          </PanelCard>
        ) : null}
      </div>
    )
  }

  return (
    <SettingsSection
      icon='lucide:book-open-text'
      isOpen={isOpen}
      title={t`Instruction`}
      variant='premium'
      onToggle={() => setIsOpen(!isOpen)}
    >
      <div
        className='flex flex-col gap-2.5 py-1'
        data-testid='agent-instruction'
      >
        {disabledReason ? (
          failed ? (
            <p
              className='rounded-lg bg-red-2 px-3 py-2 text-12 text-red-11'
              data-testid='agent-section-error'
              role='alert'
            >
              {disabledReason}
            </p>
          ) : (
            <p className='text-11 text-gray-9'>{disabledReason}</p>
          )
        ) : (
          <SettingCard
            description={t`Tell the agent what to do, in plain words.`}
            icon='lucide:book-open-text'
            title={t`Instruction`}
          >
            <div className='rounded-lg bg-blue-2 px-3 py-2 text-11 text-blue-11'>
              {t`This instruction belongs to the agent. It applies to the agent in every workflow of your company, not only this one.`}
            </div>

            <AgentLongText
              aria-label={t`Instruction`}
              disabled={Boolean(disabledReason)}
              maxRows={32}
              minRows={16}
              title={t`Instruction`}
              value={instructions}
              autosize
              onChange={onInstructions}
            />

            <div className='flex flex-wrap items-center justify-between gap-2'>
              <span
                data-testid='agent-instruction-size'
                className={
                  tooLong ? 'text-11 text-orange-11' : 'text-11 text-gray-9'
                }
              >
                {t`About ${tokens} tokens, ${chars} characters`}
                {tooLong
                  ? ` — ${t`long, consider moving detail into a skill`}`
                  : ''}
              </span>
              {improve ? (
                <Button
                  color='gray'
                  disabled={!canImprove || busy}
                  label={busy ? t`Improving...` : t`Improve with AI`}
                  leftSection={<AiBrandIcon className='size-3.5' />}
                  size='sm'
                  variant='outline'
                  onClick={runImprove}
                />
              ) : null}
            </div>
            {improveFailed ? (
              <p className='text-11 text-red-10' role='alert'>
                {t`Could not improve the instructions. Try again later.`}
              </p>
            ) : null}

            {proposal !== null ? (
              <div className='space-y-2' data-testid='agent-improve-diff'>
                <div className='text-12 font-medium text-gray-12'>
                  {t`Suggested changes`}
                </div>
                <AgentTextDiff after={proposal} before={instructions} />
                <div className='flex gap-2'>
                  <Button
                    label={t`Accept`}
                    size='sm'
                    onClick={() => {
                      onInstructions(proposal)
                      setProposal(null)
                    }}
                  />
                  <Button
                    color='gray'
                    label={t`Reject`}
                    size='sm'
                    variant='outline'
                    onClick={() => setProposal(null)}
                  />
                </div>
              </div>
            ) : null}
          </SettingCard>
        )}

        {showNote ? (
          <SettingCard
            description={t`Applies to this step only, in this workflow. It is added after the agent's instruction. The instruction above applies to every workflow that uses this agent.`}
            icon='lucide:sticky-note'
            iconClassName='text-orange-10'
            title={t`Note for this node`}
          >
            <InputTextarea
              aria-label={t`Note for this node`}
              maxLength={NOTE_LIMIT}
              rows={3}
              value={note}
              onChange={onNote}
            />
          </SettingCard>
        ) : null}
      </div>
    </SettingsSection>
  )
}
