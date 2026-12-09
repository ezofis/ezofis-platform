import { useEffect, useRef, useState } from 'react'
import { chatFormsApi, type ChatTurn } from '@/api/v6/chatForms'
import {
  chatPatch,
  editedFieldIds,
  flatFields,
  isEmpty,
  screenValues,
  toStoredValue,
} from './chatValues'

const READ_EVERY_MS = 2000
const READ_TIMES = 160

export interface ChatLine {
  from: 'agent' | 'me'
  text: string
}

interface Options {
  formModel: Record<string, any>
  panels: any[]
  workflowId: string
  onAttach: (files: File[]) => void
  onFieldChange: (fieldId: string, value: any) => void
}

/** One conversation that fills the open form. */
export default function useChatFill(options: Options) {
  const latest = useRef(options)
  latest.current = options
  // The form before the person touches it. Taken late, because some controls
  // pick their own default after the form opens.
  const start = useRef<Record<string, any> | null>(null)
  const filled = useRef<Record<string, any>>({})
  const closed = useRef(false)

  const [lines, setLines] = useState<ChatLine[]>([])
  const [turn, setTurn] = useState<ChatTurn | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [filledIds, setFilledIds] = useState<string[]>([])
  const conversation = useRef<string | null>(null)
  // Set when the screen, not the agent, asked the last question.
  const asked = useRef<string | null>(null)

  useEffect(() => {
    closed.current = false
    return () => {
      closed.current = true
    }
  }, [])

  const keepStart = () => {
    start.current ??= latest.current.formModel
    return start.current
  }

  const apply = (patch: Record<string, any>) => {
    for (const [id, value] of Object.entries(patch)) {
      filled.current[id] = value
      latest.current.onFieldChange(id, value)
    }
    setFilledIds(Object.keys(filled.current))
  }

  const edited = () =>
    editedFieldIds(
      latest.current.panels,
      latest.current.formModel,
      keepStart(),
      filled.current,
    )

  /** Answers true when the message was taken, so the box can be cleared. */
  const send = async (message: string, files: File[]): Promise<boolean> => {
    keepStart()
    // The agent did not see that question, so the answer carries its field.
    const told =
      message && asked.current ? `${asked.current}: ${message}` : message
    setBusy(true)
    setError(null)
    const mine = [message, ...files.map((f) => f.name)]
      .filter(Boolean)
      .join('\n')
    setLines((prev) => [...prev, { from: 'me', text: mine }])
    try {
      const uploaded = files.length
        ? await chatFormsApi.uploadFiles(files)
        : undefined
      const body = {
        files: uploaded,
        message: told || undefined,
        values: screenValues(latest.current.panels, latest.current.formModel),
      }
      let answer = conversation.current
        ? await chatFormsApi.turn(conversation.current, {
            ...body,
            edited: edited(),
          })
        : await chatFormsApi.start(latest.current.workflowId, body)
      conversation.current = answer.conversation
      for (let i = 0; answer.status === 'running' && i < READ_TIMES; i++) {
        await new Promise((resolve) => setTimeout(resolve, READ_EVERY_MS))
        if (closed.current) return false
        answer = await chatFormsApi.read(answer.conversation)
      }
      if (answer.status !== 'done') throw new Error('turn_failed')
      // Read what the person changed now: they may have typed while waiting.
      apply(
        chatPatch(
          latest.current.panels,
          latest.current.formModel,
          answer.values,
          edited(),
        ),
      )
      // The files the agent read also go with the request.
      if (files.length) latest.current.onAttach(files)
      asked.current = null
      setTurn(answer)
      setLines((prev) => [...prev, { from: 'agent', text: answer.reply }])
      return true
    } catch (e: any) {
      // The server's own sentence when it has one (limit reached, no agent).
      setError(e?.response?.data?.message || '')
      setLines((prev) => prev.slice(0, -1))
      return false
    } finally {
      setBusy(false)
    }
  }

  /** The person picked one of the offered matches. */
  const pick = (matchIndex: number, optionIndex: number) => {
    const match = turn?.matches[matchIndex]
    const option = match?.options[optionIndex]
    if (!match || !option) return
    const { formModel, panels } = latest.current
    const fields = flatFields(panels)
    const field = fields.find((f) => String(f.id) === match.field)
    if (!field) return
    const values: Record<string, unknown> = option.values || {}
    if (/TABLE$/.test(String(field.type).toUpperCase())) {
      const rows = Array.isArray(formModel[field.id])
        ? [...formModel[field.id]]
        : []
      const at = match.row ?? 0
      const next = Array.from(
        { length: Math.max(rows.length, at + 1) },
        (_, i) => (i === at ? values : {}),
      )
      apply({ [field.id]: toStoredValue(field, next, rows) })
    } else {
      const given = Object.keys(values).length
        ? values
        : { [field.id]: option.label }
      apply(chatPatch(panels, formModel, given, []))
    }
    setTurn({
      ...turn,
      matches: turn.matches.filter((_, i) => i !== matchIndex),
    })
  }

  /** Missing fields that are still empty in the form, the asked one first. */
  const pending = (turn?.missing || [])
    .filter(
      (m) =>
        m.row === undefined &&
        isEmpty(latest.current.formModel[m.field] ?? filled.current[m.field]),
    )
    .sort(
      (a, b) => Number(b.field === turn?.ask) - Number(a.field === turn?.ask),
    )

  /** A tapped answer fills the field at once, without asking the agent. */
  const answer = (
    value: unknown,
    shown: string,
    question: (next?: string) => string,
  ) => {
    const [current, next] = pending
    if (!current || !turn) return
    const { formModel, panels } = latest.current
    apply(chatPatch(panels, formModel, { [current.field]: value }, []))
    asked.current = next?.label ?? null
    setLines((prev) => [
      ...prev,
      { from: 'me', text: shown },
      { from: 'agent', text: question(next?.label) },
    ])
    setTurn({
      ...turn,
      ask: next?.field ?? null,
      missing: turn.missing.filter((m) => m.field !== current.field),
    })
  }

  return {
    answer,
    busy,
    error,
    filledIds,
    keepStart,
    lines,
    pending,
    pick,
    send,
    turn,
  }
}
