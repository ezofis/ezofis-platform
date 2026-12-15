import { useCallback, useEffect, useRef, useState } from 'react'

import { askAssistant, type AssistantAnswer, type AssistantSource } from '../api/assistant'
import type { IconName } from '../ui/icons'
import { Composer, ContextLine, Conversation, Hero, say, useConversation } from './AskParts'
import type { AskProps } from './Shell'

// The one Ask AI screen for every Office app: it answers about the open email / document. Only a question sent from Find
// ("Ask AI about it") searches every EZOFIS file.
// Each app gives an AskSource: what is open, how a question about it is answered, where an answer is inserted. The
// screen itself never touches Office, so an app only ever shows its own item.

/** What the app has open, as Ask AI shows it. */
export interface AskItem {
  /** Identifies it (the email's Message-ID), so the first-question check runs once per item. */
  key: string
  /** The context line under the scope switch, e.g. the subject (+ attachments) or the file name. */
  label: string
  /** Its name without extension, for "related documents" questions. */
  title: string
}

export interface AskSource<I extends AskItem = AskItem> {
  /** "outlook" / "word": the prefix of EZOFIS AI's conversation id. */
  app: string
  /** "This email" / "This document". */
  itemScope: string
  itemIcon: IconName
  suggestions: { item: string[]; all: string[] }
  placeholder: string
  /** Shown for the item's actions when nothing is open (Outlook with no email selected). */
  noItem: string
  /** True when something is open right now (decides the starting scope before `read` answers). */
  hasItem: () => boolean
  /** Reads what is open; null when nothing is. Read again each time the tab opens. */
  read: (tenantId: string) => Promise<I | null>
  /** The open item changed (Outlook: another email selected): the conversation starts again. */
  onChanged?: (handler: () => void) => () => void
  /** Answers a question about the open item (EZOFIS AI's summary, related files, or its own passages). */
  answer: (question: string, item: I, ctx: { tenantId: string; sessionId: string }) => Promise<AssistantAnswer>
  /**
   * Checked on the first question about each item ("This email" only): a notice instead of an answer, with a button
   * to its Save tab (Outlook: the email isn't saved to EZOFIS yet). null: answer normally.
   */
  firstQuestion?: (item: I) => string | null
  /** The reply when the item does not answer it. */
  notFound: string
  /** "Insert into reply" / "Insert into document": returns the toast. Absent: no insert button. */
  insert?: { label: string; icon: IconName; run: (answer: AssistantAnswer) => Promise<string> }
  /** A source chip with a passage of the item (Word: highlight it). Returns the toast, or null to search Find. */
  openSource?: (source: AssistantSource) => Promise<string | null>
}

type Scope = 'item' | 'all'

export function AskScreen<I extends AskItem>({ source, active, tenantId, firstName, onToast, question, onSearch, onOpenSave }: AskProps & { source: AskSource<I> }) {
  // Always starts on the open email / document; only a question from Find searches every file.
  const [scope, setScope] = useState<Scope>('item')
  const chat = useConversation()
  const { clear } = chat
  const [sessionId] = useState(() => `${source.app}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`)
  const [item, setItem] = useState<I | null>(null)
  /** Items whose first question was already checked in this session. */
  const checked = useRef(new Set<string>())

  const refresh = useCallback(() => {
    let live = true
    void source.read(tenantId).then(
      (next) => live && setItem(next),
      () => live && setItem(null),
    )
    return () => {
      live = false
    }
  }, [source, tenantId])

  // Read again each time the tab opens: the item may have changed, or been saved meanwhile.
  useEffect(() => (active ? refresh() : undefined), [active, refresh])

  useEffect(() => {
    if (!source.onChanged) return
    return source.onChanged(() => {
      setScope('item')
      clear()
      refresh()
    })
  }, [source, clear, refresh])

  function ask(text: string, askScope: Scope = scope) {
    const q = text.trim()
    if (askScope === 'all') {
      const message = /like this one|related|similar/i.test(q) && item?.title ? `Find documents related to "${item.title}"` : q
      return chat.ask(text, () => askAssistant(message, sessionId))
    }
    // Read what is open at the moment of asking: it may have changed since the tab opened.
    return chat.ask(
      text,
      async () => {
        const now = await source.read(tenantId).catch(() => null)
        if (!now) return say(source.noItem)
        if (source.firstQuestion && !checked.current.has(now.key)) {
          checked.current.add(now.key)
          const notice = source.firstQuestion(now)
          if (notice) return { ...say(notice), action: onOpenSave ? { label: 'Save Document', run: onOpenSave } : undefined }
        }
        return source.answer(q, now, { tenantId, sessionId })
      },
      source.notFound,
    )
  }

  // "Ask AI about it" from Find: a fresh conversation across all files.
  useEffect(() => {
    if (!question) return
    setScope('all')
    clear()
    void ask(question.text, 'all')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [question?.id])

  /** A passage of the item (Word: highlight it); any other source searches Find for it. */
  async function openSource(s: AssistantSource) {
    if (s.find && source.openSource) {
      const toast = await source.openSource(s).catch(() => 'Could not find it.')
      if (toast) return onToast(toast)
    }
    onSearch(s.label === source.itemScope ? (item?.title ?? '') : s.label)
  }

  const noItem = scope === 'item' && !item && !source.hasItem()
  const insert = source.insert && !noItem ? source.insert : undefined

  return (
    <>
      <ContextLine
        icon={scope === 'item' ? source.itemIcon : 'search'}
        context={scope === 'item' ? (noItem ? source.noItem.replace(/\.$/, '') : item?.label || source.itemScope) : 'Searching every file you can access'}
      />

      <div className="pbody" ref={chat.body}>
        {chat.messages.length === 0 ? (
          <Hero firstName={firstName} suggestions={scope === 'item' ? source.suggestions.item : source.suggestions.all} onAsk={(s) => void ask(s)}>
            {noItem ? (
              <div className="sugg">
                <p className="noitem" role="status">
                  {source.noItem}
                </p>
                {source.suggestions.item.map((s) => (
                  <button key={s} className="sg" disabled title={source.noItem}>
                    {s}
                  </button>
                ))}
              </div>
            ) : undefined}
          </Hero>
        ) : (
          <Conversation
            messages={chat.messages}
            typing={chat.typing}
            insert={insert ? { label: insert.label, icon: insert.icon, run: (a) => void insert.run(a).then(onToast) } : undefined}
            onToast={onToast}
            onSource={(s) => void openSource(s)}
          />
        )}
      </div>

      <Composer placeholder={source.placeholder} busy={chat.typing} onAsk={(q) => void ask(q)} />
    </>
  )
}
