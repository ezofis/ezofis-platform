import { useLingui } from '@lingui/react/macro'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import AiBrandIcon from '@/components/common/AiBrandIcon'
import cn from '@/utils/cn'
import NextQuestion from './NextQuestion'
import useChatFill from './useChatFill'

const MAX_FILES = 5
const MAX_FILE_BYTES = 20 * 1024 * 1024
const AI_MARK = ['rounded-lg', 'bg-primary-1', 'ring-1', 'ring-primary-6']

const card = 'rounded-lg border border-gray-3 bg-surface p-3 text-13'

interface Props {
  /** The real form: it stays mounted, so its own rules and defaults run. */
  children: ReactNode
  formModel: Record<string, any>
  panels: any[]
  workflowId: string
  onAttach: (files: File[]) => void
  onFieldChange: (fieldId: string, value: any) => void
}

/** The Conversational layout: a chat that fills the form shown next to it. */
export default function ConversationalFill({ children, ...options }: Props) {
  const { t } = useLingui()
  const chat = useChatFill(options)
  const [byHand, setByHand] = useState(false)
  const [message, setMessage] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const formRef = useRef<HTMLDivElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const started = chat.turn !== null
  const left = chat.turn?.follow_ups_left
  const noMoreTurns = left === 0
  const current = chat.pending[0]
  const after = chat.pending.length - 1

  // Marks the fields the chat filled.
  useEffect(() => {
    formRef.current
      ?.querySelectorAll<HTMLElement>('[data-field-id]')
      .forEach((el) => {
        const marked = chat.filledIds.includes(el.dataset.fieldId || '')
        AI_MARK.forEach((name) => el.classList.toggle(name, marked))
      })
  })

  const addFiles = (list: FileList | null) => {
    const added = Array.from(list || []).filter((f) => f.size <= MAX_FILE_BYTES)
    setFiles((prev) => [...prev, ...added].slice(0, MAX_FILES))
  }

  const submit = async () => {
    const text = message.trim()
    if (chat.busy || (!text && files.length === 0)) return
    if (await chat.send(text, files)) {
      setMessage('')
      setFiles([])
    }
  }

  return (
    <div className='flex min-h-0 flex-1 flex-col overflow-hidden lg:flex-row'>
      {byHand ? null : (
        <section
          data-testid='chat-fill'
          className={cn(
            'flex min-h-0 flex-col gap-3 p-4',
            started
              ? 'max-h-[55%] border-b border-gray-3 lg:max-h-none lg:w-2/5 lg:border-r lg:border-b-0'
              : 'mx-auto w-full max-w-2xl flex-1 justify-center-safe overflow-y-auto',
          )}
        >
          {started ? null : (
            <div className='flex flex-col items-center gap-2 text-center'>
              <AiBrandIcon className='size-10' />
              <p className='text-16 font-semibold text-gray-12'>
                {t`Tell me what you need`}
              </p>
              <p className='text-13 text-gray-10'>
                {t`Describe it or attach a file, and I will fill the form for you.`}
              </p>
            </div>
          )}

          <div
            aria-live='polite'
            className={cn('space-y-2 overflow-y-auto', started && 'flex-1')}
          >
            {chat.lines.map((line, i) => (
              <p
                key={i}
                className={cn(
                  card,
                  'whitespace-pre-line text-gray-12',
                  line.from === 'me' && 'ml-8 bg-primary-1',
                )}
              >
                {line.text}
              </p>
            ))}

            {chat.turn?.matches.map((match, m) => (
              <div
                className={cn(card, 'space-y-1')}
                key={`${match.field}-${m}`}
              >
                {match.options.map((option, o) => (
                  <Button
                    className='w-full'
                    key={option.label}
                    label={option.label}
                    variant='outline'
                    onClick={() => chat.pick(m, o)}
                  />
                ))}
              </div>
            ))}

            {chat.turn?.checks
              .filter((c) => c.outcome !== 'skipped')
              .map((c) => (
                <p
                  key={c.id}
                  className={cn(
                    'rounded-lg border p-3 text-13',
                    c.outcome === 'passed'
                      ? 'border-green-4 bg-green-2 text-green-12'
                      : 'border-orange-4 bg-orange-2 text-orange-12',
                  )}
                >
                  {c.outcome === 'passed' ? c.name : c.message || c.name}
                </p>
              ))}

            {chat.turn?.notes.map((note) => (
              <div className={card} key={note.text}>
                <p className='text-gray-12'>{note.text}</p>
                {note.source ? (
                  <p className='text-12 text-gray-9'>{note.source}</p>
                ) : null}
              </div>
            ))}

            {current && !chat.busy ? (
              <NextQuestion
                after={after}
                key={current.field}
                question={current}
                onAnswer={(value, shown) =>
                  chat.answer(value, shown, (next) =>
                    next
                      ? t`And what about “${next}”?`
                      : t`Thank you. The form is ready to review.`,
                  )
                }
              />
            ) : null}

            {chat.busy ? (
              <p className='flex items-center gap-2 text-13 text-gray-10'>
                <Icon className='size-4 animate-spin' name='lucide:loader-2' />
                {t`Working on it…`}
              </p>
            ) : null}
          </div>

          {chat.error !== null ? (
            <p className='text-13 text-red-11' role='alert'>
              {chat.error ||
                t`The assistant could not answer. Try again or fill the form yourself.`}
            </p>
          ) : null}

          {noMoreTurns ? (
            <p className='text-13 text-gray-11'>
              {t`No more questions in this chat. Complete the rest in the form.`}
            </p>
          ) : (
            <div className='space-y-2 rounded-xl border border-gray-4 bg-surface p-2'>
              <textarea
                aria-label={t`Your message`}
                className='min-h-16 w-full resize-none bg-transparent px-2 py-1 text-13 text-gray-12 outline-none'
                maxLength={4000}
                placeholder={t`Type here…`}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault()
                    submit()
                  }
                }}
              />
              {files.map((file, i) => (
                <Button
                  key={`${file.name}-${i}`}
                  label={`${file.name} ×`}
                  size='sm'
                  variant='outline'
                  onClick={() =>
                    setFiles((prev) => prev.filter((_, n) => n !== i))
                  }
                />
              ))}
              <div className='flex justify-between gap-2'>
                <input
                  ref={fileInput}
                  type='file'
                  hidden
                  multiple
                  onChange={(e) => {
                    addFiles(e.target.files)
                    e.target.value = ''
                  }}
                />
                <Button
                  label={t`Attach`}
                  variant='outline'
                  onClick={() => fileInput.current?.click()}
                />
                <Button
                  disabled={chat.busy || (!message.trim() && !files.length)}
                  label={t`Send`}
                  onClick={submit}
                />
              </div>
            </div>
          )}

          <button
            className='cursor-pointer self-center text-12 font-semibold text-primary-9 hover:underline active:scale-95'
            type='button'
            onClick={() => {
              chat.keepStart()
              setByHand(true)
            }}
          >
            {t`Fill the form myself`}
          </button>
        </section>
      )}

      <div
        ref={formRef}
        className={cn(
          'min-h-0 min-w-0 flex-1 flex-col overflow-hidden',
          byHand || started ? 'flex' : 'hidden',
        )}
      >
        {byHand ? (
          <button
            className='cursor-pointer self-end px-4 pt-2 text-12 font-semibold text-primary-9 hover:underline active:scale-95'
            type='button'
            onClick={() => setByHand(false)}
          >
            {t`Back to chat`}
          </button>
        ) : null}
        {children}
      </div>
    </div>
  )
}
