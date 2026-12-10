import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import Button from '@/components/base/button/Button'
import InputTextarea from '@/components/base/inputs/InputTextarea'
import Tooltip from '@/components/base/Tooltip'
import {
  estimateTokens,
  INSTRUCTION_WARN_TOKENS,
  NOTE_LIMIT,
} from '../../../utils/agentDraftModel'
import AgentLongText from './AgentLongText'
import AgentTextDiff from './AgentTextDiff'
import SettingCard from './SettingCard'
import SettingsSection from './SettingsSection'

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
  const canImprove = Boolean(improve) && !disabledReason && instructions.trim()

  const runImprove = async () => {
    if (!improve) return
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
              <Tooltip
                content={t`Rewriting with the model is not available yet.`}
                disabled={Boolean(improve)}
              >
                <span>
                  <Button
                    color='gray'
                    disabled={!canImprove || busy}
                    label={busy ? t`Improving...` : t`Improve instructions`}
                    size='sm'
                    variant='outline'
                    onClick={runImprove}
                  />
                </span>
              </Tooltip>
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
