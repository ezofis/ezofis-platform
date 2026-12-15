import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'

import { answerText, type AssistantAnswer, type AssistantSource } from '../api/assistant'
import { ApiError } from '../api/client'
import { Icon, type IconName } from '../ui/icons'
import { SlowHint } from '../ui/States'
import { logIssue } from '../log'
import { SummaryCard } from './SummaryCard'

// The Ask AI tab's parts, shared by Outlook ("This email") and Word ("This document").

export type ChatMessage = { role: 'user'; text: string } | { role: 'assistant'; answer: AssistantAnswer }

/** A one-paragraph answer. */
export function say(text: string, sources: AssistantSource[] = []): AssistantAnswer {
  return { paragraphs: [text], bullets: [], sources }
}

export const NO_CLEAR_ANSWER = 'I couldn’t find a clear answer. Try naming the supplier, document type or date.'

/**
 * The conversation: questions and answers, "typing" while EZOFIS AI works, errors as answers, and an answer with no
 * text replaced by `emptyText`. `body` is the scrolling element; it follows the newest message.
 */
export function useConversation() {
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [typing, setTyping] = useState(false)
  const body = useRef<HTMLDivElement>(null)
  const busy = useRef(false)

  useEffect(() => {
    const el = body.current
    if (!el?.scrollTo) return // scrollTo is missing in test DOMs
    const last = messages[messages.length - 1]
    // A long result (an AI summary) opens at its top, so its header and first lines are what the user sees; anything
    // else scrolls to the end, where the newest message is.
    if (last?.role === 'assistant' && last.answer.summaries && !typing) {
      const answers = el.querySelectorAll('.ma')
      const start = answers[answers.length - 1]
      if (start) {
        el.scrollTo({ top: start.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop - 8 })
        return
      }
    }
    el.scrollTo({ top: el.scrollHeight })
  }, [messages, typing])

  /** Asks `question`; `answer` is either ready (no "typing") or a promise. */
  const ask = useCallback(
    async (question: string, answer: () => AssistantAnswer | Promise<AssistantAnswer>, emptyText = NO_CLEAR_ANSWER) => {
      const q = question.trim()
      if (!q || busy.current) return
      setMessages((m) => [...m, { role: 'user', text: q }])
      const result = answer()
      if (!(result instanceof Promise)) {
        setMessages((m) => [...m, { role: 'assistant', answer: result }])
        return
      }
      busy.current = true
      setTyping(true)
      try {
        const a = await result
        const empty = !a.paragraphs.length && !a.bullets.length
        setMessages((m) => [...m, { role: 'assistant', answer: empty ? say(emptyText) : a }])
      } catch (e) {
        logIssue('Ask AI', 'Could not answer the question', e)
        const text = e instanceof ApiError ? e.message : "EZOFIS AI couldn't answer right now. Please try again in a moment."
        setMessages((m) => [...m, { role: 'assistant', answer: say(text) }])
      } finally {
        busy.current = false
        setTyping(false)
      }
    },
    [],
  )

  const clear = useCallback(() => setMessages([]), [])
  return { messages, typing, ask, clear, body }
}

/** Copies an answer's text. */
export async function copyAnswer(answer: AssistantAnswer, onToast: (text: string) => void) {
  try {
    await navigator.clipboard.writeText(answerText(answer))
    onToast('Copied')
  } catch {
    onToast('Copy is not allowed here. Select the text and copy it instead.')
  }
}

/** The line under the header: what Ask AI is looking at (the open email or document, or every file). */
export function ContextLine({ icon, context }: { icon: IconName; context: string }) {
  return (
    <div className="ctx">
      <Icon name={icon} size={14} />
      <span className="ellipsis">{context}</span>
    </div>
  )
}

/** The empty conversation: greeting and either suggestions or `children` (e.g. "Save this email first"). */
export function Hero({ firstName, suggestions, onAsk, children }: { firstName: string; suggestions: string[]; onAsk: (q: string) => void; children?: ReactNode }) {
  return (
    <div className="hero">
      <span className="big">
        <Icon name="spark" size={26} />
      </span>
      <h2>{firstName ? `Hi ${firstName}, how can I help?` : 'Hi, how can I help?'}</h2>
      {children ?? (
        <div className="sugg">
          {suggestions.map((s) => (
            <button key={s} className="sg" onClick={() => onAsk(s)}>
              {s}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

export interface InsertAction {
  /** "Insert into reply" (Outlook) or "Insert into document" (Word). */
  label: string
  icon: IconName
  run: (answer: AssistantAnswer) => void
}

/** Questions and answers with their sources and the Insert / Copy / Helpful buttons. */
export function Conversation({
  messages,
  typing,
  insert,
  onToast,
  onSource,
}: {
  messages: ChatMessage[]
  typing: boolean
  /** Left out when there is nothing to insert into (Outlook with no email selected). */
  insert?: InsertAction
  onToast: (text: string) => void
  onSource: (source: AssistantSource) => void
}) {
  return (
    <div className="msgs">
      {messages.map((m, i) =>
        m.role === 'user' ? (
          <div key={i} className="mu">
            {m.text}
          </div>
        ) : (
          <div key={i} className="ma">
            <div className="ma-body">
              <div className={m.answer.summaries ? 'bb has-summary' : 'bb'}>
                {m.answer.summaries ? (
                  m.answer.summaries.map((item, j) => <SummaryCard key={j} title={item.title} data={item.data} />)
                ) : (
                  m.answer.paragraphs.map((p, j) => <p key={j}>{p}</p>)
                )}
                {!m.answer.summaries && m.answer.bullets.length > 0 && (
                  <ul>
                    {m.answer.bullets.map((b, j) => (
                      <li key={j}>{b}</li>
                    ))}
                  </ul>
                )}
              </div>
              {m.answer.action && (
                <button className="btn pri ask-action" onClick={m.answer.action.run}>
                  <Icon name="upload" size={16} />
                  {m.answer.action.label}
                </button>
              )}
              {m.answer.sources.length > 0 && (
                <div className="srcs">
                  Sources:
                  {m.answer.sources.map((s) =>
                    s.local ? (
                      <span key={s.label} className="src local">
                        {s.label}
                      </span>
                    ) : (
                      <button key={s.label} className="src" onClick={() => onSource(s)}>
                        {s.label}
                      </button>
                    ),
                  )}
                </div>
              )}
              {!m.answer.action && <div className="acts">
                {insert && (
                  <button className="ibtn" title={insert.label} aria-label={insert.label} onClick={() => insert.run(m.answer)}>
                    <Icon name={insert.icon} size={16} />
                  </button>
                )}
                <button className="ibtn" title="Copy" aria-label="Copy" onClick={() => void copyAnswer(m.answer, onToast)}>
                  <Icon name="copy" size={16} />
                </button>
                <button className="ibtn" title="Helpful" aria-label="Helpful" onClick={() => onToast('Thanks for the feedback')}>
                  <Icon name="thumb" size={16} />
                </button>
              </div>}
            </div>
          </div>
        ),
      )}
      {typing && (
        <div className="ma">
          <div className="typing-wrap">
            <div className="typing" aria-label="EZOFIS AI is typing">
              <i />
              <i />
              <i />
            </div>
            <SlowHint text="EZOFIS AI is still working on it…" />
          </div>
        </div>
      )}
    </div>
  )
}

/** The question box and the "Only uses files you can access" line. */
export function Composer({ placeholder, busy, onAsk }: { placeholder: string; busy: boolean; onAsk: (q: string) => void }) {
  const [input, setInput] = useState('')

  function submit(e: FormEvent) {
    e.preventDefault()
    const q = input
    setInput('')
    onAsk(q)
  }

  return (
    <div className="composer">
      <form className="cbox" onSubmit={submit}>
        <label htmlFor="askIn" className="sr">
          Ask EZOFIS AI
        </label>
        <input id="askIn" autoComplete="off" placeholder={placeholder} value={input} onChange={(e) => setInput(e.target.value)} />
        <button className="send" type="submit" aria-label="Send" title="Send" disabled={busy}>
          <Icon name="send" size={18} />
        </button>
      </form>
      <p className="fine">
        <Icon name="shield" size={12} />
        Only uses files you can access. Check sources before acting.
      </p>
    </div>
  )
}
