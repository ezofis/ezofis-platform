import { useLingui } from '@lingui/react/macro'
import type { ChatFormField, ChatView } from '@/api/v6/agentTry'

const card = 'rounded-md border border-gray-4 p-3 text-13 text-gray-12'

const show = (value: unknown): string =>
  Array.isArray(value)
    ? value.map(show).join(', ')
    : value && typeof value === 'object'
      ? Object.values(value).map(show).join(' · ')
      : String(value ?? '')

/** One chat turn: the reply, what it found, and the form as filled so far. */
export default function ChatAnswer({
  form,
  view,
}: {
  form: ChatFormField[]
  view: ChatView
}) {
  const { t } = useLingui()
  const label = (id: string) => form.find((f) => f.id === id)?.label ?? id
  const missing = view.missing.map((m) => m.label).join(', ')
  const left = view.followUpsLeft

  return (
    <div className='space-y-3' data-testid='try-chat-answer'>
      <p className={card}>{view.reply}</p>

      {view.matches.map((m, i) => {
        const field = label(m.field)
        return (
          <div className={card} key={`${m.field}-${i}`}>
            <p className='font-semibold'>{t`Matches for ${field}`}</p>
            <ul className='list-disc pl-5'>
              {m.options.map((option) => (
                <li key={option}>{option}</li>
              ))}
            </ul>
          </div>
        )
      })}

      {view.checks
        .filter((c) => c.outcome !== 'skipped')
        .map((c) => (
          <p
            key={c.id}
            className={
              c.outcome === 'passed'
                ? 'rounded-md border border-green-4 bg-green-2 p-3 text-13 text-green-12'
                : 'rounded-md border border-orange-4 bg-orange-2 p-3 text-13 text-orange-12'
            }
          >
            {c.outcome === 'passed' ? c.name : c.message || c.name}
          </p>
        ))}

      {view.notes.map((n) => (
        <div className={card} key={n.text}>
          <p>{n.text}</p>
          {n.source ? <p className='text-12 text-gray-9'>{n.source}</p> : null}
        </div>
      ))}

      <dl className={card}>
        {Object.entries(view.values).map(([id, value]) => (
          <div className='flex gap-3 py-1' key={id}>
            <dt className='w-40 shrink-0 text-gray-10'>{label(id)}</dt>
            <dd className='whitespace-pre-line'>
              {Array.isArray(value) && typeof value[0] === 'object'
                ? value.map(show).join('\n')
                : show(value)}
            </dd>
          </div>
        ))}
      </dl>

      {missing ? (
        <p className='text-13 text-gray-11'>{t`Still needed: ${missing}`}</p>
      ) : null}
      <p className='text-12 text-gray-9'>
        {t`Follow-up questions left: ${left}`}
      </p>
    </div>
  )
}
