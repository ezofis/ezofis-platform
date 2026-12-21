import { useLingui } from '@lingui/react/macro'
import { useEdges, useNodes } from '@xyflow/react'
import { useEffect, useRef, useState } from 'react'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import Icon from '@/components/base/icon/Icon'
import cn from '@/utils/cn'
import type { PanelIssue } from '../panel-shell/types'
import useWorkflowStore from '../../stores/useWorkflowStore'
import BuilderConfirm from './BuilderConfirm'
import LoadingLine from './LoadingLine'
import showNotConnected from './showNotConnected'
import useStepAiOverride from './stepAiOverride'
import useApplyAnswer from './useApplyAnswer'
import useAssistantChat, { type ChatTurn } from './useAssistantChat'

interface Props<TabId extends string> {
  /** Hidden ones stay hidden until the panel is opened again. */
  dismissed: string[]
  isOpen: boolean
  issues: PanelIssue<TabId>[]
  onDismiss: (message: string) => void
  onFix: (issue: PanelIssue<TabId>) => void
  onToggle: () => void
}

/**
 * "EZOFIS AI" at the top of a step's panel: suggests what to finish on this
 * step and takes a request in plain words. UI only for now: sending shows a
 * "not connected yet" toast.
 */
export default function StepAiBox<TabId extends string>({
  dismissed,
  isOpen,
  issues,
  onDismiss,
  onFix,
  onToggle,
}: Props<TabId>) {
  const { t } = useLingui()
  const [draft, setDraft] = useState('')
  const suggestions = issues
    .filter((i) => !dismissed.includes(i.message))
    .slice(0, 2)
  const suggestionCount = suggestions.length

  const nodes = useNodes()
  const workflowId = useWorkflowStore((s) => s.workflowId)
  const stepId = useWorkflowStore((s) => s.selectedNode?.id)
  // This step's conversation; turns EZOFIS AI couldn't answer are left out, with the old "not connected yet" toast.
  const edges = useEdges()
  const chat = useAssistantChat({
    edges,
    nodes,
    stepId,
    window: 'step',
    workflowId,
  })
  const turns = chat.turns.filter((turn) => !turn.failed)
  const failedCount = chat.turns.length - turns.length
  useEffect(() => {
    if (failedCount) showNotConnected()
  }, [failedCount])
  const endRef = useRef<HTMLDivElement>(null)
  const lastDone = !!turns.at(-1)?.answer
  useEffect(() => {
    const box = endRef.current
    if (box) box.scrollTo({ behavior: 'smooth', top: box.scrollHeight })
  }, [turns.length, lastDone])

  const override = useStepAiOverride((s) =>
    stepId ? s.handlers[stepId] : undefined,
  )
  const [overrideBusy, setOverrideBusy] = useState(false)
  const send = () => {
    if (!draft.trim()) return
    if (override) {
      // The step handles the request itself (e.g. the Prompt agent rewrites its prompt).
      setOverrideBusy(true)
      void override(draft.trim()).finally(() => setOverrideBusy(false))
      setDraft('')
      return
    }
    chat.ask(draft.trim())
    setDraft('')
  }

  return (
    <section
      className='flex shrink-0 flex-col overflow-hidden rounded-xl border border-wf-brand/30 bg-surface'
      data-ai-box
    >
      <button
        aria-expanded={isOpen}
        className='flex items-center gap-2.5 bg-wf-brand-tint/60 py-2.5 pr-2.5 pl-3.5 text-left transition-colors duration-150 hover:bg-wf-brand-tint active:bg-wf-brand-tint'
        type='button'
        onClick={onToggle}
      >
        <span className='flex min-w-0 flex-1 flex-col gap-px'>
          <span className='text-13 font-semibold text-gray-13'>
            {t`EZOFIS AI`}
          </span>
          <span className='truncate text-11 text-wf-brand-deep'>
            {suggestions.length
              ? suggestions.length === 1
                ? t`1 suggestion for this step`
                : t`${suggestionCount} suggestions for this step`
              : t`Watching this step for issues`}
          </span>
        </span>
        <Icon
          name='lucide:chevron-down'
          className={cn(
            'size-4 text-wf-brand-deep transition-transform duration-200',
            isOpen && 'rotate-180',
          )}
        />
      </button>

      {isOpen && (
        <div className='animate-in fade-in flex flex-col gap-2.5 border-t border-wf-brand/20 px-3.5 py-3 duration-200'>
          {/* Only suggestions show here; with none, the box holds just the ask field. */}
          {suggestions.map((issue) => (
            <div
              className='flex flex-col gap-2 rounded-lg border border-orange-6 bg-orange-1 p-2.5'
              key={issue.message}
            >
              <span className='text-13 text-gray-12 first-letter:uppercase'>
                {issue.message}
              </span>
              <div className='flex gap-2'>
                <Button
                  className='bg-wf-brand hover:bg-wf-brand/90'
                  color='primary'
                  size='xs'
                  onClick={() => onFix(issue)}
                >
                  {t`Show me`}
                </Button>
                <Button
                  color='gray'
                  size='xs'
                  variant='ghost'
                  onClick={() => onDismiss(issue.message)}
                >
                  {t`Not now`}
                </Button>
              </div>
            </div>
          ))}

          {turns.length > 0 && (
            <div className='flex flex-col gap-2'>
              {/* One scrolling conversation; the newest answer at the bottom. */}
              <div
                className='flex max-h-72 flex-col gap-4 overflow-y-auto py-1'
                ref={endRef}
              >
                {turns.map((turn) => (
                  <StepTurn key={turn.id} turn={turn} />
                ))}
              </div>
            </div>
          )}

          <form
            className='flex items-center gap-1.5 rounded-lg border border-wf-input bg-surface py-1 pr-1 pl-2.5 focus-within:border-wf-label/50'
            onSubmit={(e) => {
              e.preventDefault()
              send()
            }}
          >
            <input
              aria-label={t`Ask AI to change this step`}
              className='h-8 min-w-0 flex-1 bg-transparent text-13 text-gray-13 outline-none placeholder:text-gray-9 focus-visible:shadow-none! focus-visible:outline-none'
              placeholder={t`Ask AI to change this step, e.g. “make it due in 2 days”`}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
            />
            {turns.length > 0 && (
              <IconButton
                ariaLabel={t`New conversation`}
                color='gray'
                icon='lucide:plus'
                size='sm'
                tooltip={t`New conversation`}
                type='button'
                variant='outline'
                onClick={chat.reset}
              />
            )}
            <IconButton
              ariaLabel={t`Send`}
              className='bg-wf-brand text-white hover:bg-wf-brand/90 disabled:bg-wf-brand/35 disabled:text-white'
              color='primary'
              disabled={!draft.trim() || overrideBusy}
              icon='lucide:arrow-up'
              size='sm'
              tooltip={t`Send`}
              type='submit'
              variant='solid'
            />
          </form>
          {overrideBusy ? (
            <LoadingLine
              steps={[t`Reading the prompt...`, t`Writing the changes...`]}
            />
          ) : null}
        </div>
      )}
    </section>
  )
}

/** One question and EZOFIS AI's answer, with its own Apply. */
function StepTurn({ turn }: { turn: ChatTurn }) {
  const { t } = useLingui()
  const applier = useApplyAnswer()
  const answer = turn.answer
  return (
    // Same look as the chat at the bottom of the canvas: the question as a bubble on the
    // right, the answer beside the AI mark, and no "You" / "EZOFIS AI" labels.
    <div className='flex flex-col gap-3'>
      <span className='max-w-[85%] self-end rounded-xl rounded-br-sm bg-primary-1 px-3 py-1.5 text-13 text-primary-11'>
        {turn.question}
      </span>
      {!answer ? (
        <LoadingLine
          loop
          steps={[
            t`Reading this step`,
            t`Asking EZOFIS AI`,
            t`Writing the answer`,
          ]}
        />
      ) : (
        <div className='animate-in fade-in slide-in-from-bottom-1 flex items-start gap-2.5 duration-300'>
          {applier.done && (
            <span className='flex size-8 shrink-0 items-center justify-center text-green-11'>
              <Icon className='size-4' name='lucide:check' />
            </span>
          )}
          <div className='flex min-w-0 flex-1 flex-col gap-1.5 pt-1'>
            {answer.title && (
              <span className='text-13 font-semibold text-gray-13'>
                {answer.title}
              </span>
            )}
            {answer.lead && (
              <span className='text-13 leading-relaxed text-gray-10'>
                {answer.lead}
              </span>
            )}
            {answer.items.map((item) => (
              <span
                key={item.key}
                className={cn(
                  'flex flex-col gap-0.5 rounded-md border px-2 py-1.5 text-12',
                  item.tone === 'warn'
                    ? 'border-orange-6 bg-orange-1'
                    : 'border-gray-3 bg-surface',
                )}
              >
                <span className='font-semibold text-gray-13'>{item.title}</span>
                {item.text && <span className='text-gray-10'>{item.text}</span>}
                {item.fixes?.map((fix) => (
                  <span className='text-gray-11' key={fix.setting}>
                    {fix.setting}: {fix.old} → {fix.next}
                  </span>
                ))}
              </span>
            ))}
            {answer.builder && (
              <BuilderConfirm builder={answer.builder} size='xs' />
            )}
            {!answer.builder && answer.applyLabel && (
              <Button
                className='self-start'
                color='primary'
                disabled={applier.applying || applier.done}
                size='xs'
                leftSection={
                  <Icon
                    className={cn(
                      'size-3.5',
                      applier.applying && 'animate-spin',
                    )}
                    name={
                      applier.done
                        ? 'lucide:check'
                        : applier.applying
                          ? 'lucide:loader-circle'
                          : 'lucide:check-check'
                    }
                  />
                }
                onClick={() => answer && applier.apply(answer)}
              >
                {applier.done
                  ? t`Applied`
                  : applier.applying
                    ? t`Applying…`
                    : t`Apply`}
              </Button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
