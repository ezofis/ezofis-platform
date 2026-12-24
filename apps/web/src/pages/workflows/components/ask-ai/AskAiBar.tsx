import type { Node } from '@xyflow/react'
import { useLingui } from '@lingui/react/macro'
import { useEdges, useNodes } from '@xyflow/react'
import { useEffect, useRef, useState } from 'react'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import Icon from '@/components/base/icon/Icon'
import AiBrandIcon from '@/components/common/AiBrandIcon'
import cn from '@/utils/cn'
import type { BuilderAction } from './builderActions'
import useAskAiStore from '../../stores/useAskAiStore'
import useWorkflowStore from '../../stores/useWorkflowStore'
import { orderSteps, routeAskQuestion } from '../../utils/askAi'
import { countStepIssues, getStepKind } from '../../utils/stepIssues'
import { isFilledValue } from '../../utils/validateWorkflowSettings'
import useStepKindHints from '../nodes/useStepKindHints'
import BuilderConfirm from './BuilderConfirm'
import LoadingLine from './LoadingLine'
import useApplyAnswer from './useApplyAnswer'
import useAssistantChat, { type ChatTurn } from './useAssistantChat'
import useStepFixes, { type StepFix } from './useStepFixes'

export interface Answer {
  done: boolean
  items: AnswerItem[]
  lead: string
  meta: string[]
  /** What the AI does before it answers, shown one line at a time. */
  ops: string[]
  title: string
  /** Primary action; every one ends in the "not connected yet" toast. */
  applyLabel?: string
  /** The API's check refused the suggested change; the reason is in the items. */
  blocked?: boolean
  /** Canvas changes EZOFIS AI proposes; run after the user confirms. */
  builder?: { actions: BuilderAction[]; danger: boolean; title: string }
  /** EZOFIS AI's changes behind applyLabel, and the design version they were made on. */
  changes?: Record<string, unknown>[]
  etag?: string
  fixQuestion?: string
  /** A preview of where new steps would go. */
  flow?: { isNew: boolean; label: string }[]
}

export interface AnswerItem {
  key: string
  mark: string
  text: string
  title: string
  tone: Tone
  /** Proposed changes, shown as old → new. */
  fixes?: StepFix[]
  /** Opens this step's settings. */
  node?: Node
  tag?: string
}

export type Tone = 'new' | 'ok' | 'plain' | 'warn'

const stepName = (node: Node) =>
  String(node.data?.label || node.data?.name || node.id)

/**
 * The Ask AI bar at the bottom of the canvas. UI only for now: answers are
 * built from the steps on the canvas, and applying one shows a "not
 * connected yet" toast. Nothing is sent or changed.
 */
export default function AskAiBar() {
  const { t } = useLingui()
  const nodes = useNodes()
  const edges = useEdges()
  const kindHints = useStepKindHints()
  /** The hint without its "Kind:" prefix, e.g. "A person reviews the request…". */
  const describe = (node: Node) => {
    const kind = getStepKind(node.data)
    const hint = (kind && kindHints[kind]) || ''
    const text = hint.includes(': ') ? hint.slice(hint.indexOf(': ') + 2) : hint
    return text ? text[0].toUpperCase() + text.slice(1) : t`Step`
  }
  /** A short story of the workflow, built from its steps. */
  const summary = () => {
    const named = (list: Node[]) => list.map(stepName).filter(Boolean)
    const first = steps[0] ? stepName(steps[0]) : t`Start`
    const agents = named(steps.filter((n) => getStepKind(n.data) === 'agent'))
    const people = named(steps.filter((n) => getStepKind(n.data) === 'human'))
    const end = steps.find((n) => getStepKind(n.data) === 'end')
    const agentNames = agents.join(', ')
    const peopleNames = people.join(', ')
    const peopleCount = people.length
    const endName = end ? stepName(end) : ''
    const parts = [t`Requests come in through ${first}.`]
    if (agentNames) parts.push(t`${agentNames} does the first pass with AI.`)
    if (peopleCount)
      parts.push(
        peopleCount === 1
          ? t`Then ${peopleNames} checks it.`
          : t`Then ${peopleCount} people steps check it: ${peopleNames}.`,
      )
    if (endName) parts.push(t`It closes at ${endName}.`)
    return parts.join(' ')
  }
  const stepFixes = useStepFixes()
  const workflowName = useWorkflowStore((s) => s.workflowName)
  const hasFolder = useWorkflowStore((s) => isFilledValue(s.folder))
  const { close, isOpen, open, question, view } = useAskAiStore()
  const { autoMinimize, autoRestore, minimize, restore } = useAskAiStore()
  // The add-step menu collapses the bar while it is open, and gives it back after.
  const addMenuOpen = useWorkflowStore((s) => s.addMenu.isOpen)
  const closeAddMenu = useWorkflowStore((s) => s.closeAddMenu)
  useEffect(() => {
    if (addMenuOpen) autoMinimize()
    else autoRestore()
  }, [addMenuOpen, autoMinimize, autoRestore])
  const expand = () => {
    if (addMenuOpen) closeAddMenu()
    restore()
  }
  const [draft, setDraft] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  // The header button opens the bar; put the cursor in it.
  useEffect(() => {
    if (isOpen && !question) inputRef.current?.focus()
  }, [isOpen, question])

  const steps = orderSteps(nodes, edges)
  const issueSteps = steps
    .map((node) => ({
      count: countStepIssues(node, nodes, edges, { hasFolder }),
      node,
    }))
    .filter((s) => s.count > 0)
  const totalIssues = issueSteps.reduce((sum, s) => sum + s.count, 0)
  const stepCount = steps.length
  const issueStepCount = issueSteps.length
  const name = workflowName || t`this workflow`

  const send = (text: string) => {
    const q = text.trim()
    if (!q) return
    open()
    chat.ask(q)
    setDraft('')
  }

  const openStep = (node: Node) => {
    useWorkflowStore.getState().selectNode(node)
  }

  const buildAnswer = (q: string): Answer => {
    const kind = routeAskQuestion(q)

    if (kind === 'fix') {
      if (!issueSteps.length)
        return {
          done: true,
          items: [],
          lead: t`Every step has what it needs. I'll speak up if something changes.`,
          meta: [t`Checked ${stepCount} steps`],
          ops: [
            t`Checking ${stepCount} steps`,
            t`Looking for missing settings`,
          ],
          title: t`Nothing to fix`,
        }
      const nextNameOf = (node: Node) => {
        const at = steps.findIndex((n) => n.id === node.id)
        const after = steps.slice(at + 1).find((n) => n.id !== node.id)
        return after ? stepName(after) : ''
      }
      const fixCount = issueSteps.reduce(
        (sum, { node }) =>
          sum + stepFixes(node, nodes, edges, nextNameOf(node)).length,
        0,
      )
      const firstName = stepName(issueSteps[0].node)
      return {
        applyLabel: fixCount === 1 ? t`Apply fix` : t`Apply ${fixCount} fixes`,
        done: false,
        items: issueSteps.map(({ count, node }, i) => ({
          fixes: stepFixes(node, nodes, edges, nextNameOf(node)),
          key: node.id,
          mark: '!',
          node,
          tag: count === 1 ? t`1 to fix` : t`${count} to fix`,
          text: t`Here is what I would set. Check it in the step if you prefer.`,
          title: stepName(node) || String(i + 1),
          tone: 'warn',
        })),
        lead: t`Here is what I will change. Nothing is saved until you apply.`,
        meta: [
          t`Checked ${stepCount} steps`,
          t`${totalIssues} to fix`,
          t`Sample answer`,
        ],
        ops: [
          t`Checking ${stepCount} steps`,
          t`Found ${totalIssues} to fix`,
          t`Preparing the changes`,
        ],
        title:
          issueSteps.length === 1
            ? totalIssues === 1
              ? t`1 issue in ${firstName}, ready to fix`
              : t`${totalIssues} issues in ${firstName}, ready to fix`
            : t`${issueStepCount} steps need attention`,
      }
    }

    if (kind === 'plan') {
      const last = steps.filter((n) => getStepKind(n.data) !== 'end').at(-1)
      const end = steps.find((n) => getStepKind(n.data) === 'end')
      const lastName = last ? stepName(last) : t`Start`
      const endName = end ? stepName(end) : t`End`
      return {
        applyLabel: t`Apply plan`,
        done: false,
        flow: [
          { isNew: false, label: lastName },
          { isNew: true, label: t`New step` },
          { isNew: false, label: endName },
        ],
        items: [
          {
            key: 'add',
            mark: '1',
            tag: t`New step`,
            text: t`Based on: “${q}”`,
            title: t`Add a step after ${lastName}`,
            tone: 'new',
          },
          {
            key: 'settings',
            mark: '2',
            tag: t`After applying`,
            text: t`I could not tell every setting from your question.`,
            title: t`You finish the settings`,
            tone: 'warn',
          },
        ],
        lead: t`Here is what I would change. Nothing changes until you apply it.`,
        meta: [t`1 new step`, t`Sample answer`],
        ops: [
          t`Reading your request`,
          t`Finding where it fits`,
          t`Drafting the plan`,
        ],
        title: t`Plan: ${q}`,
      }
    }

    return {
      done: totalIssues === 0,
      fixQuestion: totalIssues ? fixChip : undefined,
      items: steps.map((node, i) => {
        const fix = countStepIssues(node, nodes, edges, { hasFolder })
        return {
          key: node.id,
          mark: String(i + 1),
          node,
          tag: fix ? (fix === 1 ? t`1 to fix` : t`${fix} to fix`) : undefined,
          text: describe(node),
          title: stepName(node),
          tone: fix ? 'warn' : 'plain',
        }
      }),
      lead: summary(),
      meta: [
        t`Read ${stepCount} steps`,
        totalIssues ? t`${totalIssues} to fix` : t`All set`,
      ],
      ops: [
        t`Reading ${stepCount} steps`,
        t`Checking each step's settings`,
        t`Writing the summary`,
      ],
      title: t`How “${name}” works`,
    }
  }

  // One step with issues: name it, as in the design ("Fix 1 issue in 'AP Invoice'").
  const onlyIssueStep =
    issueSteps.length === 1 ? String(issueSteps[0].node.data?.label || '') : ''
  const fixChip = onlyIssueStep
    ? totalIssues === 1
      ? t`Fix 1 issue in “${onlyIssueStep}”`
      : t`Fix ${totalIssues} issues in “${onlyIssueStep}”`
    : t`What should I fix?`
  // Suggest only what fits: no rejection alert where nothing can be rejected.
  const canReject = edges.some((e) =>
    /reject/i.test(String(e.data?.action || e.data?.proceedAction || '')),
  )
  // A new workflow has only its trigger and end: help build it, nothing to explain yet.
  const kinds = steps.map((n) => getStepKind(n.data))
  const isNew = kinds.every(
    (k) => k === 'email' || k === 'start' || k === 'end',
  )
  const starterChips: { label: string; warn?: boolean }[] = [
    { label: t`Add an approval step` },
    ...(kinds.includes('email')
      ? [{ label: t`Start with a form instead of email` }]
      : []),
    { label: t`Build a workflow from my description` },
  ]
  const builtChips: { label: string; warn?: boolean }[] = [
    { label: t`Explain this workflow` },
    ...(totalIssues ? [{ label: fixChip, warn: true }] : []),
    ...(canReject ? [{ label: t`Add a Slack alert when rejected` }] : []),
    { label: t`Add an approval step` },
  ]
  const chips = isNew ? starterChips : builtChips
  const workflowId = useWorkflowStore((s) => s.workflowId)
  // The conversation with EZOFIS AI; a turn it couldn't answer shows the canvas-built answer as before.
  const chat = useAssistantChat({
    edges,
    nodes,
    window: 'bottom',
    workflowId,
  })
  const endRef = useRef<HTMLDivElement>(null)
  const turnCount = chat.turns.length
  const lastDone = !!chat.turns.at(-1)?.answer || !!chat.turns.at(-1)?.failed
  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [turnCount, lastDone])
  const thinking: Answer = {
    done: false,
    items: [],
    lead: '',
    meta: [],
    ops: [t`Reading this workflow`, t`Asking EZOFIS AI`, t`Writing the answer`],
    title: '',
  }
  const answerOf = (turn: ChatTurn): Answer =>
    turn.answer
      ? { ...turn.answer, ops: [] }
      : turn.failed
        ? buildAnswer(turn.question)
        : thinking

  // Collapsed: a small pill in the same spot; click it to open the bar again.
  if (view === 'minimized')
    return (
      <div
        className='pointer-events-none absolute inset-x-0 bottom-5 z-20 flex justify-center'
        data-ask-ai-bar
      >
        <button
          className='animate-in fade-in slide-in-from-bottom-2 pointer-events-auto flex h-10 items-center gap-2 rounded-full border border-wf-line bg-surface pr-3.5 pl-3 text-13 font-medium text-gray-12 shadow-lg transition-colors duration-200 hover:border-wf-brand hover:bg-wf-brand-tint active:scale-[0.98]'
          title={t`Open EZOFIS AI`}
          type='button'
          onClick={expand}
        >
          <AiBrandIcon className='size-4.5' variant='outline-purple' />
          {t`Ask EZOFIS AI`}
          <Icon className='size-3.5 text-gray-9' name='lucide:chevron-up' />
        </button>
      </div>
    )

  return (
    <div
      className='pointer-events-none absolute inset-x-0 bottom-5 z-20 flex flex-col items-center pr-3 pl-14 2xl:px-20'
      data-ask-ai-bar
    >
      {/* Drawer-style handle on the top edge: collapses the bar to a pill. */}
      <button
        aria-label={t`Minimise EZOFIS AI`}
        className='group pointer-events-auto -mb-px flex h-5 w-12 items-center justify-center rounded-t-lg border border-b-0 border-wf-line bg-surface text-gray-8 transition-colors duration-150 hover:text-gray-12 active:scale-95'
        title={t`Minimise`}
        type='button'
        onClick={minimize}
      >
        <Icon
          className='size-3.5 transition-transform duration-150 group-hover:translate-y-px'
          name='lucide:chevron-down'
        />
      </button>
      <div className='pointer-events-auto flex w-full max-w-[660px] flex-col overflow-hidden rounded-2xl border border-wf-line bg-surface shadow-lg'>
        {/* As in the design: answers sit above the input; the quick questions stay under it. */}
        {isOpen && turnCount > 0 && (
          <div className='animate-in fade-in slide-in-from-bottom-2 flex max-h-[min(460px,55vh)] flex-col border-b border-gray-3 duration-200'>
            {/* One title for the conversation, as in the design; answers carry no title of their own. */}
            {/* Same header spacing as the step's EZOFIS AI box: 13px title, 11px line under it, 1px apart. */}
            <div className='flex items-center gap-2.5 border-b border-wf-brand/20 bg-wf-brand-tint/40 py-2.5 pr-2.5 pl-3.5'>
              <div className='flex min-w-0 flex-1 flex-col gap-px'>
                <span className='text-13 font-semibold text-gray-13'>
                  {t`EZOFIS AI`}
                </span>
                <span className='truncate text-11 text-wf-brand-deep'>
                  {t`Knows this workflow · ${name}`}
                </span>
              </div>
              {/* Clear starts a new conversation; it replaces the old "+" button by the input. */}
              <Button
                color='gray'
                label={t`Clear`}
                size='sm'
                title={t`Clear the chat and start a new conversation`}
                variant='ghost'
                onClick={chat.reset}
              />
              <IconButton
                ariaLabel={t`Close Ask AI`}
                color='gray'
                icon='lucide:x'
                tooltip={t`Close`}
                variant='ghost'
                onClick={close}
              />
            </div>
            <div className='flex flex-col gap-4 overflow-y-auto p-4'>
              {chat.turns.map((turn) => (
                <AnswerView
                  answer={answerOf(turn)}
                  key={`${turn.id}-${turn.answer || turn.failed ? 'done' : 'wait'}`}
                  question={turn.question}
                  waiting={!turn.answer && !turn.failed}
                  onAsk={send}
                  onOpenStep={openStep}
                />
              ))}
              <div ref={endRef} />
            </div>
          </div>
        )}

        <form
          className='flex items-center gap-2.5 p-2.5'
          onSubmit={(e) => {
            e.preventDefault()
            send(draft)
          }}
        >
          <span className='flex size-6 shrink-0 items-center justify-center'>
            <AiBrandIcon className='size-5' variant='outline-purple' />
          </span>
          <input
            aria-label={t`Ask EZOFIS AI`}
            className='h-9 min-w-0 flex-1 bg-transparent text-14 text-gray-13 outline-none placeholder:text-gray-9 focus-visible:shadow-none! focus-visible:outline-none'
            placeholder={t`Ask EZOFIS AI to add a step, connect an app, or explain this workflow…`}
            ref={inputRef}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onFocus={open}
          />
          <IconButton
            ariaLabel={t`Send`}
            className='bg-wf-brand text-white hover:bg-wf-brand/90 disabled:bg-wf-brand/35 disabled:text-white'
            color='primary'
            disabled={!draft.trim()}
            icon='lucide:arrow-right'
            tooltip={t`Send`}
            type='submit'
            variant='solid'
          />
        </form>
        {!(isOpen && turnCount > 0) && (
          <div className='flex flex-wrap gap-1.5 px-2.5 pb-2.5'>
            {chips.slice(0, 3).map((chip) => (
              <button
                key={chip.label}
                type='button'
                className={cn(
                  'h-7.5 rounded-full border px-2.5 text-12 font-medium transition-colors duration-150 active:scale-[0.98]',
                  chip.warn
                    ? 'border-orange-5 bg-wf-warning-bg text-wf-warning hover:bg-orange-3'
                    : 'border-wf-line bg-wf-surface text-wf-label hover:bg-gray-2',
                )}
                onClick={() => send(chip.label)}
              >
                {chip.label}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

function AnswerView({
  answer,
  question,
  waiting = false,
  onAsk,
  onOpenStep,
}: {
  answer: Answer
  question: string
  /** EZOFIS AI is still answering: keep the working lines on screen. */
  waiting?: boolean
  onAsk: (text: string) => void
  onOpenStep: (node: Node) => void
}) {
  const { t } = useLingui()
  // Show the AI working through its steps first, then the answer.
  const [phase, setPhase] = useState(0)
  useEffect(() => {
    setPhase(0)
    const id = setInterval(
      () => setPhase((p) => (waiting ? p : Math.min(p + 1, answer.ops.length))),
      420,
    )
    return () => clearInterval(id)
    // Restart only for a new question.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [question])
  const applier = useApplyAnswer()
  const working = waiting || phase < answer.ops.length
  return (
    <div className='flex flex-col gap-3'>
      <span className='max-w-[80%] self-end rounded-xl rounded-br-sm bg-primary-1 px-3 py-1.5 text-13 text-primary-11'>
        {question}
      </span>

      {working && (
        // One line, its text moving on step by step: while EZOFIS AI answers, and for the canvas-built answer.
        <div className='pl-1'>
          <LoadingLine
            every={waiting ? 2200 : 420}
            loop={waiting}
            steps={answer.ops.length ? answer.ops : ['…']}
          />
        </div>
      )}

      {!working && (
        <div className='animate-in fade-in slide-in-from-bottom-1 flex flex-col gap-3 duration-300'>
          <div className='flex items-start gap-3'>
            {/* Answers carry no AI mark; only an applied change shows the green tick. */}
            {applier.done && (
              <span className='flex size-8 shrink-0 items-center justify-center text-green-11'>
                <Icon className='size-4' name='lucide:check' />
              </span>
            )}
            {/* Empty parts are left out, so a plain reply lines up with its icon. */}
            <div className='flex min-w-0 flex-1 flex-col gap-1.5 pt-0.5'>
              {answer.meta.length > 0 && (
                <div className='mb-0.5 flex flex-wrap gap-1.5'>
                  {answer.meta.map((m) => (
                    <span
                      className='rounded-full border border-wf-brand/30 bg-wf-brand-tint px-2 py-0.5 text-11 font-medium text-wf-brand-deep'
                      key={m}
                    >
                      {m}
                    </span>
                  ))}
                </div>
              )}
              {answer.title && (
                <span className='text-15 font-semibold text-gray-13'>
                  {answer.title}
                </span>
              )}
              {answer.lead && (
                <span className='text-13 leading-relaxed text-gray-10'>
                  {answer.lead}
                </span>
              )}
            </div>
          </div>

          {answer.flow && (
            <div className='ml-9 flex flex-col gap-1.5 rounded-xl border border-gray-3 bg-gray-1 p-3'>
              <span className='text-11 font-semibold tracking-wide text-gray-10 uppercase'>
                {t`Preview`}
              </span>
              <div className='flex flex-wrap items-center gap-1.5'>
                {answer.flow.map((step, i) => (
                  <span
                    className='flex items-center gap-1.5'
                    key={step.label + i}
                  >
                    <span
                      className={cn(
                        'rounded-lg px-2.5 py-1 text-12 font-medium',
                        step.isNew
                          ? 'border border-dashed border-primary-7 bg-primary-1 text-primary-11'
                          : 'border border-gray-4 bg-surface text-gray-12',
                      )}
                    >
                      {step.label}
                      {step.isNew && (
                        <span className='text-10 ml-1.5 font-bold'>{t`NEW`}</span>
                      )}
                    </span>
                    {i < (answer.flow?.length ?? 0) - 1 && (
                      <Icon
                        className='size-3.5 text-gray-9'
                        name='lucide:arrow-right'
                      />
                    )}
                  </span>
                ))}
              </div>
            </div>
          )}

          {answer.items.length > 0 && (
            <ul className='ml-9 flex flex-col gap-2'>
              {answer.items.map((item) => (
                <li
                  key={item.key}
                  className={cn(
                    'flex items-start gap-3 rounded-xl border px-3.5 py-2.5',
                    item.tone === 'warn'
                      ? 'border-orange-6 bg-orange-1'
                      : 'border-gray-3 bg-surface',
                  )}
                >
                  <span
                    className={cn(
                      'flex size-5 shrink-0 items-center justify-center rounded-full text-11 font-semibold',
                      item.tone === 'warn' && 'bg-orange-3 text-orange-11',
                      item.tone === 'new' && 'bg-primary-2 text-primary-11',
                      item.tone === 'ok' && 'bg-green-2 text-green-11',
                      item.tone === 'plain' && 'bg-gray-2 text-gray-11',
                    )}
                  >
                    {item.mark}
                  </span>
                  <span className='flex min-w-0 flex-1 flex-col gap-0.5'>
                    <span className='flex flex-wrap items-center gap-1.5'>
                      <span className='text-13 font-semibold text-gray-13'>
                        {item.title}
                      </span>
                      {item.tag && (
                        <span
                          className={cn(
                            'rounded-full px-1.5 py-0.5 text-11 font-semibold',
                            item.tone === 'warn'
                              ? 'bg-orange-3 text-orange-11'
                              : 'bg-primary-2 text-primary-11',
                          )}
                        >
                          {item.tag}
                        </span>
                      )}
                    </span>
                    <span className='text-12 text-gray-10'>{item.text}</span>
                    {item.fixes && item.fixes.length > 0 && (
                      <span className='mt-1.5 flex flex-col gap-1'>
                        {item.fixes.map((fix, n) => (
                          <span
                            className='flex flex-wrap items-center gap-1.5 text-12'
                            key={`${fix.setting}-${n}`}
                          >
                            <span className='font-medium text-gray-12'>
                              {fix.setting}
                            </span>
                            <span className='rounded-md bg-gray-2 px-1.5 py-0.5 text-gray-10 line-through'>
                              {fix.old}
                            </span>
                            <Icon
                              className='size-3.5 text-gray-9'
                              name='lucide:arrow-right'
                              aria-hidden
                            />
                            <span className='rounded-md bg-green-2 px-1.5 py-0.5 font-medium text-green-11'>
                              {fix.next}
                            </span>
                          </span>
                        ))}
                      </span>
                    )}
                  </span>
                  {item.node && (
                    <Button
                      className='shrink-0'
                      color='primary'
                      size='xs'
                      variant='ghost'
                      onClick={() => item.node && onOpenStep(item.node)}
                    >
                      {t`Open`}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}

          {answer.builder && <BuilderConfirm builder={answer.builder} />}
          {!answer.builder && (answer.applyLabel || answer.fixQuestion) && (
            <div className='flex flex-wrap gap-2'>
              {answer.applyLabel ? (
                <Button
                  color='primary'
                  disabled={applier.applying || applier.done}
                  size='sm'
                  leftSection={
                    <Icon
                      className={cn(
                        'size-4',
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
                  onClick={() => applier.apply(answer)}
                >
                  {applier.done
                    ? t`Applied`
                    : applier.applying
                      ? t`Applying…`
                      : t`Apply`}
                </Button>
              ) : (
                <Button
                  color='primary'
                  size='sm'
                  onClick={() =>
                    answer.fixQuestion && onAsk(answer.fixQuestion)
                  }
                >
                  {t`Fix it`}
                </Button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
