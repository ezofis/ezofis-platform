import type { Node } from '@xyflow/react'
import { useLingui } from '@lingui/react/macro'
import { useReactFlow } from '@xyflow/react'
import type { Option } from '@/types/option'
import IconButton from '@/components/base/button/IconButton'
import Icon from '@/components/base/icon/Icon'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputSelectMultiple from '@/components/base/inputs/InputSelectMultiple'
import InputSwitch from '@/components/base/inputs/InputSwitch'
import InputText from '@/components/base/inputs/InputText'
import cn from '@/utils/cn'
import PanelCard from '../../panel-shell/PanelCard'
import PlainWords from '../../panel-shell/PlainWords'

export type EmailCondField =
  'attach' | 'attname' | 'body' | 'from' | 'subject' | 'to'
export interface EmailCondition {
  field: EmailCondField
  id: string
  op: EmailCondOp
  value: string
}
/** `about`: Laya (AI) decides whether the subject / body is about the value, by meaning, not words. */
export type EmailCondOp =
  'about' | 'contains' | 'ends' | 'is' | 'is_not' | 'not_contains' | 'starts'

/** Fields that can use the AI `about` operator. */
const AI_FIELDS: EmailCondField[] = ['subject', 'body']

export type EmailMatchMode = 'all' | 'any'

type Data = Record<string, unknown>

const ATTACH_TYPES = ['PDF', 'Image', 'Excel', 'Word', 'Any file']

/** The step's saved conditions; a step saved before them is read from its older subject / body / sender fields. */
export function readEmailConditions(data: Data): EmailCondition[] {
  if (Array.isArray(data.emailConditions))
    return data.emailConditions as EmailCondition[]
  const list: EmailCondition[] = []
  const split = (value: unknown) =>
    String(value || '')
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean)
  if (data.mailSubjectEnabled)
    split(data.mailSubjectToMonitor).forEach((value) =>
      list.push({
        field: 'subject',
        id: `s${list.length}`,
        op: 'contains',
        value,
      }),
    )
  if (data.mailContentEnabled)
    split(data.mailContentToMonitor).forEach((value) =>
      list.push({
        field: 'body',
        id: `b${list.length}`,
        op: 'contains',
        value,
      }),
    )
  if (data.fromMailAddressEnabled && Array.isArray(data.fromMailAddresses))
    (data.fromMailAddresses as { id?: unknown; name?: unknown }[]).forEach(
      (address) =>
        list.push({
          field: 'from',
          id: `f${list.length}`,
          op: 'contains',
          value: String(address.name ?? address.id ?? ''),
        }),
    )
  if (data.hasAttachmentEnabled)
    list.push({ field: 'attach', id: 'a', op: 'is', value: 'Any file' })
  return list
}

/** Keeps the step's older condition fields (sent to the API as mailInitiate.conditions) in step with the new list. */
const legacyFields = (conds: EmailCondition[]): Data => {
  const values = (field: EmailCondField) =>
    conds
      .filter((c) => c.field === field && c.op === 'contains' && c.value.trim())
      .map((c) => c.value.trim())
  const subject = values('subject')
  const body = values('body')
  const from = values('from')
  return {
    fromMailAddressEnabled: from.length > 0,
    fromMailAddresses: from.map((value) => ({ id: value, name: value })),
    hasAttachmentEnabled: conds.some(
      (c) => c.field === 'attach' && c.op === 'is',
    ),
    mailContentEnabled: body.length > 0,
    mailContentToMonitor: body.join(', '),
    mailSubjectEnabled: subject.length > 0,
    mailSubjectToMonitor: subject.join(', '),
  }
}

/** "Which emails to pick up?" and "Keep attachments" on the Gmail / Outlook step, saved on the step. */
export default function EmailConditionsCard({ node }: { node: Node }) {
  const { t } = useLingui()
  const { setNodes } = useReactFlow()
  const data = (node.data || {}) as Data
  const conds = readEmailConditions(data)
  const match: EmailMatchMode = data.emailMatchMode === 'any' ? 'any' : 'all'
  const keepAttachments = data.keepAttachments !== false

  const patch = (next: Data) =>
    setNodes((nodes) =>
      nodes.map((n) =>
        n.id === node.id ? { ...n, data: { ...n.data, ...next } } : n,
      ),
    )
  const saveConds = (next: EmailCondition[]) =>
    patch({ emailConditions: next, ...legacyFields(next) })
  const update = (id: string, change: Partial<EmailCondition>) =>
    saveConds(conds.map((c) => (c.id === id ? { ...c, ...change } : c)))

  const fieldOptions: { id: EmailCondField; name: string }[] = [
    { id: 'subject', name: t`Subject` },
    { id: 'from', name: t`From` },
    { id: 'to', name: t`To` },
    { id: 'body', name: t`Body text` },
    { id: 'attach', name: t`Attachment type` },
    { id: 'attname', name: t`Attachment name` },
  ]
  const textOps: { id: EmailCondOp; name: string }[] = [
    { id: 'contains', name: t`contains` },
    { id: 'not_contains', name: t`doesn't contain` },
    { id: 'is', name: t`is exactly` },
    { id: 'starts', name: t`starts with` },
    { id: 'ends', name: t`ends with` },
  ]
  const attachOps: { id: EmailCondOp; name: string }[] = [
    { id: 'is', name: t`is` },
    { id: 'is_not', name: t`is not` },
  ]
  const attachOptions = ATTACH_TYPES.map((id) => ({
    id,
    name: id === 'Any file' ? t`Any file` : id,
  }))
  const placeholders: Partial<Record<EmailCondField, string>> = {
    attname: t`e.g. INV-`,
    body: t`e.g. PO number`,
    from: t`e.g. @supplier.com`,
    subject: t`e.g. Request`,
    to: t`e.g. ap@`,
  }
  const modes: { id: EmailMatchMode; label: string }[] = [
    { id: 'all', label: t`All conditions` },
    { id: 'any', label: t`Any condition` },
  ]

  const aiOps: { id: EmailCondOp; name: string }[] = [
    { id: 'about', name: t`is about (AI)` },
    ...textOps,
  ]
  const opsOf = (field: EmailCondField) =>
    field === 'attach' ? attachOps : AI_FIELDS.includes(field) ? aiOps : textOps
  const phrase = (c: EmailCondition) => {
    const field = fieldOptions.find((o) => o.id === c.field)?.name ?? ''
    const op = opsOf(c.field).find((o) => o.id === c.op)?.name ?? c.op
    const value =
      c.field === 'attach'
        ? (attachOptions.find((o) => o.id === c.value)?.name ?? c.value)
        : `“${c.value.trim() || '…'}”`
    return `${field.toLowerCase()} ${op} ${value}`
  }
  const joined = conds
    .map(phrase)
    .join(match === 'all' ? ` ${t`and`} ` : ` ${t`or`} `)
  const summary = conds.length
    ? t`Pick up emails where ${joined}.`
    : t`Every new email starts a request.`

  const categoryOptions: Option[] = [
    {
      description: t`A bill or invoice asking for payment.`,
      id: 'invoice',
      name: t`Invoice`,
    },
    {
      description: t`Someone asking for a quote, price or proposal.`,
      id: 'enquiry',
      name: t`Enquiry`,
    },
    {
      description: t`An order placed for goods or services.`,
      id: 'purchase_order',
      name: t`Purchase order`,
    },
    {
      description: t`Someone reporting a problem or asking for help.`,
      id: 'support',
      name: t`Support`,
    },
    {
      description: t`A refund, replacement, compensation or warranty claim.`,
      id: 'claim',
      name: t`Claim`,
    },
    {
      description: t`A resume or application for a job.`,
      id: 'job_application',
      name: t`Job application`,
    },
  ]
  const categories = Array.isArray(data.emailCategories)
    ? (data.emailCategories as string[])
    : []
  const categoryNames = categoryOptions
    .filter((o) => categories.includes(String(o.id)))
    .map((o) => o.name)
    .join(', ')
  const categorySummary = categories.length
    ? t`Pick up only emails that are: ${categoryNames}.`
    : t`No category check — every email that matches the conditions is picked up.`

  const addCondition = () =>
    saveConds([
      ...conds,
      { field: 'subject', id: `c${Date.now()}`, op: 'contains', value: '' },
    ])

  return (
    <>
      <PanelCard
        description={t`Only matching emails are read. Each one starts a request and moves on to the next step connected on the canvas.`}
        title={t`Which emails to pick up?`}
      >
        <div className='flex flex-wrap items-center gap-2.5'>
          <span className='text-12 font-medium text-gray-11'>
            {t`Pick up emails that match`}
          </span>
          <div
            aria-label={t`Match mode`}
            className='flex gap-1 rounded-lg bg-gray-2 p-0.5'
            role='radiogroup'
          >
            {modes.map((mode) => (
              <button
                aria-checked={mode.id === match}
                key={mode.id}
                role='radio'
                type='button'
                className={cn(
                  'h-7.5 rounded-md px-3 text-12 font-semibold transition-colors duration-150 active:scale-[0.98]',
                  mode.id === match
                    ? 'bg-surface text-gray-13 shadow-sm'
                    : 'text-gray-10 hover:text-gray-13',
                )}
                onClick={() => patch({ emailMatchMode: mode.id })}
              >
                {mode.label}
              </button>
            ))}
          </div>
        </div>

        <div className='flex flex-col gap-2'>
          {conds.map((c) => (
            <div
              className='animate-in fade-in slide-in-from-top-1 grid grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)_minmax(0,1.2fr)_36px] items-center gap-1.5 duration-150'
              key={c.id}
            >
              <InputSelect
                aria-label={t`Email part`}
                options={fieldOptions}
                value={fieldOptions.find((o) => o.id === c.field) ?? null}
                onChange={(option) => {
                  if (!option) return
                  const field = option.id as EmailCondField
                  const toAttach = field === 'attach'
                  const wasAttach = c.field === 'attach'
                  const loseAi = c.op === 'about' && !AI_FIELDS.includes(field)
                  update(c.id, {
                    field,
                    ...(toAttach !== wasAttach
                      ? {
                          op: toAttach ? 'is' : 'contains',
                          value: toAttach ? 'PDF' : '',
                        }
                      : loseAi
                        ? { op: 'contains' }
                        : {}),
                  })
                }}
              />
              <InputSelect
                aria-label={t`Condition`}
                options={opsOf(c.field)}
                value={opsOf(c.field).find((o) => o.id === c.op) ?? null}
                onChange={(option) =>
                  option && update(c.id, { op: option.id as EmailCondOp })
                }
              />
              {c.field === 'attach' ? (
                <InputSelect
                  aria-label={t`Attachment type`}
                  options={attachOptions}
                  value={attachOptions.find((o) => o.id === c.value) ?? null}
                  onChange={(option) =>
                    option && update(c.id, { value: String(option.id) })
                  }
                />
              ) : (
                <InputText
                  aria-label={t`Value`}
                  value={c.value}
                  placeholder={
                    c.op === 'about'
                      ? t`e.g. a quote request`
                      : placeholders[c.field]
                  }
                  onChange={(value) => update(c.id, { value })}
                />
              )}
              <IconButton
                ariaLabel={t`Remove condition`}
                color='gray'
                icon='lucide:x'
                variant='ghost'
                onClick={() => saveConds(conds.filter((x) => x.id !== c.id))}
              />
            </div>
          ))}
          {conds.length === 0 && (
            <div className='rounded-lg border border-dashed border-gray-5 p-3 text-center text-12 text-gray-10'>
              {t`No conditions — every new email starts a request.`}
            </div>
          )}
        </div>

        <button
          className='flex h-10 items-center justify-center gap-1.5 rounded-lg border border-dashed border-gray-6 bg-surface text-13 font-semibold text-primary-9 transition-colors duration-150 hover:border-primary-7 hover:bg-primary-1 active:scale-[0.99]'
          type='button'
          onClick={addCondition}
        >
          <Icon className='size-4' name='lucide:plus' />
          {t`Add condition`}
        </button>

        <PlainWords>{summary}</PlainWords>
      </PanelCard>

      <PanelCard
        description={t`AI reads the subject and the mail content and picks up only emails of these categories. Leave empty to skip this check.`}
        title={t`Email categories`}
      >
        <InputSelectMultiple
          aria-label={t`Email categories`}
          options={categoryOptions}
          placeholder={t`Search and select categories...`}
          value={categoryOptions.filter((o) => categories.includes(String(o.id)))}
          clearable
          searchable
          onChange={(value) =>
            patch({ emailCategories: (value || []).map((o) => o.id) })
          }
        />
        <PlainWords>{categorySummary}</PlainWords>
      </PanelCard>

      <section className='animate-in fade-in flex shrink-0 items-center gap-4 rounded-xl border border-wf-line bg-surface p-4 duration-200'>
        <div className='flex min-w-0 flex-1 flex-col gap-0.5'>
          <span className='text-14 font-semibold text-wf-ink'>
            {t`Keep attachments`}
          </span>
          <span className='text-12 text-gray-10'>
            {t`Store PDFs and images with the request so agents can read them.`}
          </span>
        </div>
        <InputSwitch
          aria-label={t`Keep attachments`}
          checked={keepAttachments}
          onChange={(checked) => patch({ keepAttachments: checked })}
        />
      </section>
    </>
  )
}
