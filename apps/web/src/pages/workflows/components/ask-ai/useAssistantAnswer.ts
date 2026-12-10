import type { Node } from '@xyflow/react'
import { useLingui } from '@lingui/react/macro'
import { useEffect, useState } from 'react'
import {
  type AssistantBlock,
  type AssistantWindow,
  askWorkflowAssistant,
} from '@/api/v6/workflowAssistant'
import type { Answer, AnswerItem } from './AskAiBar'
import type { BuilderAction } from './builderActions'

const str = (v: unknown) => (v == null ? '' : String(v))

/** The agent's blocks in the shape the Ask AI answer view already shows. */
export function blocksToAnswer(
  blocks: AssistantBlock[],
  nodes: Node[],
  fallbackTitle: string,
  etag?: null | string,
  labels: {
    cannot: (title: string) => string
    cannotApply: string
    fixQuestion: string
    toFix: (n: number) => string
  } = {
    cannot: (title) => `Can't do this: ${title}`,
    cannotApply: 'This change would add a problem to the workflow.',
    fixQuestion: 'What should I fix?',
    toFix: (n) => `${n} to fix`,
  },
): Answer {
  const nodeOf = (id: unknown) => nodes.find((n) => n.id === str(id))
  const answer: Answer = {
    done: false,
    items: [],
    lead: '',
    meta: [],
    ops: [],
    title: '',
  }
  const leads: string[] = []
  blocks.forEach((b, i) => {
    switch (b.type) {
      case 'chips':
        answer.meta.push(...((b.items as unknown[]) || []).map(str))
        break
      case 'tag':
        answer.meta.push(str(b.text))
        break
      case 'title':
        answer.title ||= str(b.text)
        break
      case 'text':
        leads.push(str(b.text))
        break
      case 'ok':
        answer.done = true
        leads.push(str(b.text))
        break
      case 'steps':
        ;((b.items as Record<string, unknown>[]) || []).forEach((s, n) => {
          const issues = Number(s.issues) || 0
          answer.items.push({
            key: `s${i}-${n}`,
            mark: str(s.no || n + 1),
            node: nodeOf(s.stepId),
            tag: issues ? labels.toFix(issues) : undefined,
            text: str(s.note),
            title: str(s.name),
            tone: issues ? 'warn' : 'plain',
          } satisfies AnswerItem)
        })
        break
      case 'fix':
        answer.items.push({
          fixes: b.setting
            ? [{ next: str(b.to), old: str(b.from), setting: str(b.setting) }]
            : undefined,
          key: `f${i}`,
          mark: '!',
          node: nodeOf(b.stepId),
          text: str(b.why),
          title: str(b.name),
          tone: 'warn',
        })
        break
      case 'action': {
        // The API's check ran before this answer was shown.
        const check = b.check as
          | {
              canApply?: boolean
              message?: string
              newIssues?: { fix?: string; text?: string }[]
            }
          | undefined
        if (check?.canApply === false) {
          // Refused: say why, and offer nothing to apply.
          answer.items.push({
            key: `a${i}`,
            mark: '!',
            text:
              check.message ||
              (check.newIssues || [])
                .map((x) => [x.text, x.fix].filter(Boolean).join(' '))
                .filter(Boolean)
                .join(' ') ||
              labels.cannotApply,
            title: labels.cannot(str(b.title)),
            tone: 'warn',
          })
          answer.blocked = true
          break
        }
        if (!answer.applyLabel && Array.isArray(b.changes)) {
          answer.applyLabel = str(b.title)
          answer.changes = b.changes as Record<string, unknown>[]
        }
        answer.items.push({
          key: `a${i}`,
          mark: '+',
          text: str(b.why),
          title: str(b.title),
          tone: 'new',
        })
        break
      }
      case 'builder': {
        const actions = Array.isArray(b.actions)
          ? (b.actions as BuilderAction[])
          : []
        if (!actions.length || answer.builder) break
        answer.builder = { actions, danger: !!b.danger, title: str(b.title) }
        answer.items.push({
          key: `b${i}`,
          mark: b.danger ? '!' : '+',
          text: str(b.why),
          title: str(b.title),
          tone: b.danger ? 'warn' : 'new',
        })
        break
      }
      case 'connect_mailbox':
        answer.items.push({
          key: `m${i}`,
          mark: '@',
          text: str(b.why),
          title: str(b.email) || 'Connect a mailbox',
          tone: 'new',
        })
        break
    }
  })
  answer.lead = leads.filter(Boolean).join(' ')
  // As in the design: an answer that lists problems offers "Fix it", unless it already has a change to apply.
  if (
    !answer.applyLabel &&
    !answer.builder &&
    !answer.blocked &&
    answer.items.some((i) => i.tone === 'warn')
  )
    answer.fixQuestion = labels.fixQuestion
  answer.title ||= fallbackTitle
  if (etag) answer.etag = etag
  return answer
}

/**
 * Asks EZOFIS AI (agents service) for the question. While it works `answer`
 * is null; when the call fails `failed` is true so the caller can keep its
 * own answer.
 */
export default function useAssistantAnswer(args: {
  nodes: Node[]
  question: null | string
  /** Goes up on every send, so the same words asked again are a new question. */
  askId?: number
  stepId?: string
  window: AssistantWindow
  workflowId: null | number | string
}) {
  const { t } = useLingui()
  const { askId = 0, nodes, question, stepId, window, workflowId } = args
  const [state, setState] = useState<{
    answer: Answer | null
    failed: boolean
    askId: number
    question: null | string
  }>({ answer: null, askId: -1, failed: false, question: null })

  useEffect(() => {
    if (!question) return
    if (!workflowId) {
      setState({ answer: null, askId, failed: true, question })
      return
    }
    let live = true
    setState({ answer: null, askId, failed: false, question })
    askWorkflowAssistant({ message: question, stepId, window, workflowId })
      .then((reply) => {
        if (live)
          setState({
            answer: blocksToAnswer(
              reply.blocks || [],
              nodes,
              t`EZOFIS AI`,
              reply.etag,
              {
                cannot: (title) => t`Can't do this: ${title}`,
                cannotApply: t`This change would add a problem to the workflow.`,
                fixQuestion: t`What should I fix?`,
                toFix: (n) => t`${n} to fix`,
              },
            ),
            askId,
            failed: false,
            question,
          })
      })
      .catch(() => {
        if (live) setState({ answer: null, askId, failed: true, question })
      })
    return () => {
      live = false
    }
    // Ask once per question; nodes are read when the reply arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [askId, question, stepId, window, workflowId])

  const current = state.question === question && state.askId === askId
  return {
    answer: current ? state.answer : null,
    failed: current && state.failed,
    loading: !!question && (!current || (!state.answer && !state.failed)),
  }
}
