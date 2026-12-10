import type { Edge, Node } from '@xyflow/react'
import { useLingui } from '@lingui/react/macro'
import { create } from 'zustand'
import {
  type AssistantWindow,
  askWorkflowAssistant,
  clearWorkflowAssistant,
} from '@/api/v6/workflowAssistant'
import type { Answer } from './AskAiBar'
import { canvasForAi } from './builderActions'
import { blocksToAnswer } from './useAssistantAnswer'

export interface ChatTurn {
  answer: Answer | null
  failed: boolean
  id: number
  question: string
}

/**
 * The conversations on screen, one per window (and per step), so closing the
 * bar or opening another step keeps them. EZOFIS AI keeps its own memory of
 * each conversation; "New conversation" clears both.
 */
const useChats = create<{
  chats: Record<string, ChatTurn[]>
  next: number
}>()(() => ({ chats: {}, next: 1 }))

const chatKey = (
  workflowId: null | number | string,
  window: AssistantWindow,
  stepId?: string,
) => `${workflowId ?? ''}:${window}:${window === 'step' ? (stepId ?? '') : ''}`

const update = (key: string, id: number, patch: Partial<ChatTurn>) =>
  useChats.setState((s) => ({
    chats: {
      ...s.chats,
      [key]: (s.chats[key] || []).map((turn) =>
        turn.id === id ? { ...turn, ...patch } : turn,
      ),
    },
  }))

export default function useAssistantChat(args: {
  edges: Edge[]
  nodes: Node[]
  stepId?: string
  window: AssistantWindow
  workflowId: null | number | string
}) {
  const { t } = useLingui()
  const { edges, nodes, stepId, window, workflowId } = args
  const key = chatKey(workflowId, window, stepId)
  const turns = useChats((s) => s.chats[key]) || []

  const ask = (question: string) => {
    const id = useChats.getState().next
    useChats.setState((s) => ({
      chats: {
        ...s.chats,
        [key]: [
          ...(s.chats[key] || []),
          { answer: null, failed: false, id, question },
        ],
      },
      next: s.next + 1,
    }))
    if (!workflowId) {
      update(key, id, { failed: true })
      return
    }
    askWorkflowAssistant({
      canvas: canvasForAi(nodes, edges),
      message: question,
      stepId,
      window,
      workflowId,
    })
      .then((reply) =>
        update(key, id, {
          answer: blocksToAnswer(reply.blocks || [], nodes, '', reply.etag, {
            cannot: (title) => t`Can't do this: ${title}`,
            cannotApply: t`This change would add a problem to the workflow.`,
            fixQuestion: t`What should I fix?`,
            toFix: (n) => t`${n} to fix`,
          }),
        }),
      )
      .catch(() => update(key, id, { failed: true }))
  }

  const reset = () => {
    useChats.setState((s) => ({ chats: { ...s.chats, [key]: [] } }))
    if (workflowId)
      clearWorkflowAssistant({ stepId, window, workflowId }).catch(() => {})
  }

  return { ask, reset, turns }
}
