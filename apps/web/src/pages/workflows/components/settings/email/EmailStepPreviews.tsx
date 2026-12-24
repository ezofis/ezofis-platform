import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import Badge from '@/components/base/Badge'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import InputSegmentedControl from '@/components/base/inputs/InputSegmentedControl'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputSwitch from '@/components/base/inputs/InputSwitch'
import InputText from '@/components/base/inputs/InputText'
import InputTextarea from '@/components/base/inputs/InputTextarea'
import cn from '@/utils/cn'
import { PreviewCard } from '../../agent/SamplePreviews'
import showNotConnected from '../../ask-ai/showNotConnected'
import PlainWords from '../../panel-shell/PlainWords'

/**
 * Parts of the Email step design that have no backend yet: the "send an
 * email" mode and the condition builder (the API doesn't read the trigger
 * condition fields). Shown only while the sample preview switch is on, always
 * marked as a preview, and nothing here is saved to the step.
 */

export type EmailMode = 'read' | 'send'

type AttachType = 'any' | 'excel' | 'image' | 'pdf' | 'word'

type CondField =
  'attachName' | 'attachType' | 'body' | 'from' | 'subject' | 'to'
interface Condition {
  attach: AttachType
  field: CondField
  id: number
  op: CondOp
  value: string
}
type CondOp = 'contains' | 'is' | 'notContains' | 'startsWith'

/** "Which emails to pick up?": a condition builder with sample rows. */
export function EmailConditionsPreview() {
  const { t } = useLingui()
  const [match, setMatch] = useState<'all' | 'any'>('all')
  const [keepFiles, setKeepFiles] = useState(true)
  const [conds, setConds] = useState<Condition[]>([
    {
      attach: 'pdf',
      field: 'subject',
      id: 1,
      op: 'contains',
      value: 'Invoice',
    },
    { attach: 'pdf', field: 'attachType', id: 2, op: 'is', value: '' },
  ])

  const fieldOptions = [
    { id: 'subject', name: t`Subject` },
    { id: 'from', name: t`From` },
    { id: 'to', name: t`To` },
    { id: 'body', name: t`Body text` },
    { id: 'attachType', name: t`Attachment type` },
    { id: 'attachName', name: t`Attachment name` },
  ]
  const matchOptions = [
    { id: 'all', name: t`All` },
    { id: 'any', name: t`Any` },
  ]
  const opOptions = [
    { id: 'contains', name: t`contains` },
    { id: 'is', name: t`is` },
    { id: 'startsWith', name: t`starts with` },
    { id: 'notContains', name: t`doesn't contain` },
  ]
  const attachOptions = [
    { id: 'pdf', name: t`PDF` },
    { id: 'image', name: t`Image` },
    { id: 'excel', name: t`Excel` },
    { id: 'word', name: t`Word` },
    { id: 'any', name: t`Any file` },
  ]
  const nameOf = (list: { id: string; name: string }[], id: string) =>
    list.find((o) => o.id === id)?.name ?? ''

  const update = (id: number, patch: Partial<Condition>) =>
    setConds((list) => list.map((c) => (c.id === id ? { ...c, ...patch } : c)))

  const phrase = (c: Condition) => {
    if (c.field === 'attachType') {
      const kind = nameOf(attachOptions, c.attach)
      return c.attach === 'any'
        ? t`it has an attachment`
        : t`it has a ${kind} attached`
    }
    const field = nameOf(fieldOptions, c.field).toLowerCase()
    const op = nameOf(opOptions, c.op)
    const value = c.value.trim() || '…'
    return t`the ${field} ${op} “${value}”`
  }

  const joined = conds
    .map(phrase)
    .join(match === 'all' ? ` ${t`and`} ` : ` ${t`or`} `)
  const summary = conds.length
    ? t`Pick up emails where ${joined}.`
    : t`Every new email starts a request.`

  return (
    <PreviewCard
      description={t`Only matching emails are read. Each one starts a request and moves on to the next step connected on the canvas.`}
      icon='lucide:filter'
      title={t`Which emails to pick up?`}
    >
      <div className='flex flex-col gap-3'>
        <div className='flex items-center gap-2 text-13 text-gray-11'>
          <span>{t`Pick up emails that match`}</span>
          <InputSegmentedControl
            options={matchOptions}
            value={matchOptions.find((o) => o.id === match) ?? matchOptions[0]}
            onChange={(v) => setMatch(v.id as 'all' | 'any')}
          />
        </div>

        {conds.map((c) => (
          <div
            className='animate-in fade-in slide-in-from-top-1 flex flex-col gap-2 rounded-lg border border-gray-3 bg-surface p-2.5 duration-150'
            key={c.id}
          >
            <div className='flex items-start gap-2'>
              <div className='grid flex-1 grid-cols-2 gap-2'>
                <InputSelect
                  aria-label={t`Email part`}
                  options={fieldOptions}
                  value={fieldOptions.find((o) => o.id === c.field) ?? null}
                  onChange={(o) =>
                    o && update(c.id, { field: o.id as CondField })
                  }
                />
                {c.field !== 'attachType' && (
                  <InputSelect
                    aria-label={t`Match type`}
                    options={opOptions}
                    value={opOptions.find((o) => o.id === c.op) ?? null}
                    onChange={(o) => o && update(c.id, { op: o.id as CondOp })}
                  />
                )}
              </div>
              <Button
                aria-label={t`Remove condition`}
                icon='lucide:x'
                size='sm'
                variant='subtle'
                onClick={() =>
                  setConds((list) => list.filter((x) => x.id !== c.id))
                }
              />
            </div>
            {c.field === 'attachType' ? (
              <InputSegmentedControl
                className='[&_button]:whitespace-nowrap'
                options={attachOptions}
                value={
                  attachOptions.find((o) => o.id === c.attach) ??
                  attachOptions[0]
                }
                onChange={(v) => update(c.id, { attach: v.id as AttachType })}
              />
            ) : (
              <InputText
                aria-label={t`Value`}
                placeholder={t`Type a word or address`}
                value={c.value}
                onChange={(v) => update(c.id, { value: v })}
              />
            )}
          </div>
        ))}

        {conds.length === 0 && (
          <p className='text-12 text-gray-10'>
            {t`No conditions. Every new email starts a request.`}
          </p>
        )}

        <div>
          <Button
            icon='lucide:plus'
            size='sm'
            variant='outline'
            onClick={() =>
              setConds((list) => [
                ...list,
                {
                  attach: 'pdf',
                  field: 'subject',
                  id: Math.max(0, ...list.map((x) => x.id)) + 1,
                  op: 'contains',
                  value: '',
                },
              ])
            }
          >
            {t`Add condition`}
          </Button>
        </div>

        <PlainWords>{summary}</PlainWords>

        <div className='flex items-center gap-3 border-t border-gray-3 pt-3'>
          <div className='flex min-w-0 flex-1 flex-col'>
            <span className='text-13 font-medium text-gray-13'>
              {t`Keep attachments`}
            </span>
            <span className='text-12 text-gray-10'>
              {t`Store PDFs and images with the request so agents can read them.`}
            </span>
          </div>
          <InputSwitch
            aria-label={t`Keep attachments`}
            checked={keepFiles}
            onChange={setKeepFiles}
          />
        </div>
      </div>
    </PreviewCard>
  )
}

/** "What should this step do?": read incoming emails (real) or send one (preview). */
export function EmailModeChoice({
  mode,
  previewOn,
  onChange,
}: {
  mode: EmailMode
  previewOn: boolean
  onChange: (mode: EmailMode) => void
}) {
  const { t } = useLingui()
  const choices: {
    desc: string
    icon: string
    id: EmailMode
    preview: boolean
    title: string
  }[] = [
    {
      desc: t`Each new email in a mailbox starts a request.`,
      icon: 'lucide:inbox',
      id: 'read',
      preview: false,
      title: t`Read incoming emails`,
    },
    {
      desc: t`Send a message when a request reaches this step.`,
      icon: 'lucide:send',
      id: 'send',
      preview: true,
      title: t`Send an email`,
    },
  ]

  return (
    <div className='grid grid-cols-2 gap-2' role='radiogroup'>
      {choices
        .filter((c) => !c.preview || previewOn)
        .map((c) => {
          const disabled = c.preview && !previewOn
          const active = mode === c.id
          return (
            <button
              aria-checked={active}
              disabled={disabled}
              key={c.id}
              role='radio'
              type='button'
              className={cn(
                'animate-in fade-in flex flex-col gap-1 rounded-xl border p-3 text-left transition-colors duration-150',
                active
                  ? 'border-primary-8 bg-primary-1 ring-2 ring-primary-3'
                  : 'border-gray-3 bg-surface hover:border-primary-6 active:bg-primary-1',
                disabled && 'cursor-not-allowed opacity-60 hover:border-gray-3',
              )}
              onClick={() => onChange(c.id)}
            >
              <span className='flex items-center gap-2'>
                <Icon className='size-4 text-primary-10' name={c.icon} />
                <span className='text-13 font-semibold text-gray-13'>
                  {c.title}
                </span>
              </span>
              <span className='text-12 text-gray-10'>{c.desc}</span>
              {c.preview && (
                <span className='pt-1'>
                  <Badge
                    color='gold'
                    label={previewOn ? t`Preview` : t`Coming soon`}
                  />
                </span>
              )}
            </button>
          )
        })}
    </div>
  )
}

/** The "Send an email" mode: recipients, sender, message and files. */
export function SendEmailPreview() {
  const { t } = useLingui()
  const recipientOptions = [
    { id: 'vendor', name: t`Vendor email (from the request)` },
    { id: 'ap', name: t`AP team (group)` },
    { id: 'starter', name: t`Person who started it` },
    { id: 'approver', name: t`Approver` },
  ]
  const senderOptions = [
    { id: 'ap', name: t`ap-inbox@example.com · Gmail` },
    { id: 'noreply', name: t`noreply@example.com · EZOFIS` },
  ]
  const fields = [t`Vendor`, t`Request No`, t`Amount`, t`Due date`]
  const vendorTok = `{${fields[0]}}`
  const numberTok = `{${fields[1]}}`

  const [to, setTo] = useState<string[]>(['vendor'])
  const [from, setFrom] = useState('ap')
  const [subject, setSubject] = useState(
    t`We received your invoice · ${numberTok}`,
  )
  const [body, setBody] = useState(
    t`Hello ${vendorTok},

Thanks, we received your email. Your request number is ${numberTok}. We'll let you know when it moves on.`,
  )
  const [attach, setAttach] = useState(false)

  const left = recipientOptions.filter((o) => !to.includes(o.id))

  return (
    <>
      <PreviewCard
        description={t`People, groups, or an email address read from the request.`}
        icon='lucide:users'
        title={t`Who gets the email?`}
      >
        <div className='flex flex-col gap-2'>
          <div className='flex flex-wrap gap-1.5'>
            {to.map((id) => (
              <span
                className='animate-in fade-in zoom-in-95 flex items-center gap-1 rounded-full bg-primary-2 py-0.5 pr-1 pl-2.5 text-12 font-medium text-primary-11'
                key={id}
              >
                {recipientOptions.find((o) => o.id === id)?.name}
                <button
                  aria-label={t`Remove`}
                  className='rounded-full p-0.5 hover:bg-primary-4 active:bg-primary-5'
                  type='button'
                  onClick={() => setTo((l) => l.filter((x) => x !== id))}
                >
                  <Icon className='size-3' name='lucide:x' />
                </button>
              </span>
            ))}
          </div>
          {left.length > 0 && (
            <InputSelect
              aria-label={t`Add a recipient`}
              options={left}
              placeholder={t`+ Add`}
              value={null}
              onChange={(o) => o && setTo((l) => [...l, String(o.id)])}
            />
          )}
          {to.length === 0 && (
            <p className='text-12 text-red-10'>
              {t`Add at least one recipient, or the email has nowhere to go.`}
            </p>
          )}
          <InputSelect
            label={t`Send from`}
            options={senderOptions}
            value={senderOptions.find((o) => o.id === from) ?? null}
            onChange={(o) => o && setFrom(String(o.id))}
          />
        </div>
      </PreviewCard>

      <PreviewCard icon='lucide:mail' title={t`Message`}>
        <div className='flex flex-col gap-2'>
          <div className='flex justify-end'>
            <Button size='sm' variant='outline' onClick={showNotConnected}>
              {t`Write with AI`}
            </Button>
          </div>
          <InputText label={t`Subject`} value={subject} onChange={setSubject} />
          <InputTextarea
            label={t`Body`}
            minRows={4}
            value={body}
            autosize
            onChange={setBody}
          />
          <div className='flex flex-wrap items-center gap-1.5 text-12 text-gray-10'>
            <span>{t`Insert a field:`}</span>
            {fields.map((f) => (
              <button
                className='rounded-md border border-gray-3 bg-surface px-2 py-0.5 text-12 text-gray-12 transition-colors hover:border-primary-6 hover:bg-primary-1 active:bg-primary-2'
                key={f}
                type='button'
                onClick={() => setBody((b) => `${b}{${f}}`)}
              >
                {`{${f}}`}
              </button>
            ))}
          </div>
          <div className='flex items-center gap-3 border-t border-gray-3 pt-3'>
            <div className='flex min-w-0 flex-1 flex-col'>
              <span className='text-13 font-medium text-gray-13'>
                {t`Attach the request files`}
              </span>
              <span className='text-12 text-gray-10'>
                {t`Adds the files attached to the request.`}
              </span>
            </div>
            <InputSwitch
              aria-label={t`Attach the request files`}
              checked={attach}
              onChange={setAttach}
            />
          </div>
        </div>
      </PreviewCard>
    </>
  )
}
