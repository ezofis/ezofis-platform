import type { Node } from '@xyflow/react'
import { useLingui } from '@lingui/react/macro'
import { useQueries } from '@tanstack/react-query'
import { useReactFlow } from '@xyflow/react'
import { useState } from 'react'
import type { Option } from '@/types/option'
import {
  listMailboxRecentSenders,
  tuneEmailCategory,
} from '@/api/v6/emailIntake'
import Button from '@/components/base/button/Button'
import InputSwitch from '@/components/base/inputs/InputSwitch'
import InputText from '@/components/base/inputs/InputText'
import Combobox from '@/components/base/inputs/select/Combobox'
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

/**
 * A category the user made on this step (id `custom:…`). Prepared in the background like WatchFox's custom types: until
 * it is `ready`, the filter asks whether the email is about its description.
 */
interface CustomCategory {
  description: string
  id: string
  label: string
  status: 'failed' | 'preparing' | 'ready'
  error?: string
  excludes?: { question: string; threshold: number }[]
  question?: string
  threshold?: number
}

const NEW_CATEGORY = 'newcat|'

/** A condition typed or picked in the search box: `new|field|op|value`. */
const NEW = 'new|'
const COND = 'cond:'

/** "from: @acme.com" → field from, text "@acme.com"; text without a field word → field null. */
const parseSearch = (
  search: string,
): { field: EmailCondField | null; text: string } => {
  const m = search.match(
    /^\s*(from|to|subject|body|attachment name|attachment)\s*:?\s*(.*)$/i,
  )
  if (!m) return { field: null, text: search.trim() }
  const word = m[1].toLowerCase()
  const field: EmailCondField =
    word === 'attachment name'
      ? 'attname'
      : word === 'attachment'
        ? 'attach'
        : (word as EmailCondField)
  return { field, text: m[2].trim() }
}

/**
 * "Email categories" on the Gmail / Outlook step: one search box for everything that decides which emails are
 * picked up. Categories (AI, EZOFIS Decide), the mailbox's recent senders as suggestions, and any typed value
 * ("from: @acme.com", "subject: INV", "body is about a quote") become chips. All chips must match. Saved on the step
 * as `emailCategories` and `emailConditions`; "Keep attachments" stays below.
 */
export default function EmailConditionsCard({
  connectorIds = [],
  node,
}: {
  connectorIds?: string[]
  node: Node
}) {
  const { t } = useLingui()
  const { setNodes } = useReactFlow()
  const [search, setSearch] = useState('')
  const [draft, setDraft] = useState<null | {
    description: string
    label: string
  }>(null)
  const data = (node.data || {}) as Data
  const conds = readEmailConditions(data)
  const keepAttachments = data.keepAttachments !== false

  const senderQueries = useQueries({
    queries: connectorIds.map((id) => ({
      queryKey: ['email-intake', 'recent-senders', id],
      retry: false,
      staleTime: 5 * 60 * 1000,
      queryFn: () => listMailboxRecentSenders(id),
    })),
  })
  const senders = [...new Set(senderQueries.flatMap((q) => q.data ?? []))]
  const domains = [
    ...new Set(
      senders.map((a) => `@${a.split('@')[1]}`).filter((d) => d.length > 1),
    ),
  ]

  const patch = (next: Data) =>
    setNodes((nodes) =>
      nodes.map((n) =>
        n.id === node.id ? { ...n, data: { ...n.data, ...next } } : n,
      ),
    )

  const fieldNames: Record<EmailCondField, string> = {
    attach: t`Attachment`,
    attname: t`Attachment name`,
    body: t`Body`,
    from: t`From`,
    subject: t`Subject`,
    to: t`To`,
  }
  const opNames: Record<EmailCondOp, string> = {
    about: t`is about (AI)`,
    contains: t`contains`,
    ends: t`ends with`,
    is: t`is`,
    is_not: t`is not`,
    not_contains: t`doesn't contain`,
    starts: t`starts with`,
  }
  const phrase = (c: Pick<EmailCondition, 'field' | 'op' | 'value'>) =>
    c.field === 'attach'
      ? `${fieldNames.attach} ${opNames[c.op]} ${c.value === 'Any file' ? t`any file` : c.value}`
      : `${fieldNames[c.field]} ${opNames[c.op]} “${c.value}”`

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
  const customs = (
    Array.isArray(data.emailCustomCategories) ? data.emailCustomCategories : []
  ) as CustomCategory[]
  const customName = (c: CustomCategory) =>
    c.status === 'preparing'
      ? `${c.label} · ${t`preparing…`}`
      : c.status === 'failed'
        ? `${c.label} · ${t`not prepared`}`
        : c.label
  categoryOptions.push(
    ...customs.map((c) => ({ id: c.id, name: customName(c) })),
  )
  const categoryIds = categoryOptions.map((o) => String(o.id))
  const categories = Array.isArray(data.emailCategories)
    ? (data.emailCategories as string[]).filter((id) =>
        categoryIds.includes(id),
      )
    : []

  const newOption = (
    field: EmailCondField,
    op: EmailCondOp,
    value: string,
    description?: string,
  ): Option => ({
    description,
    id: `${NEW}${field}|${op}|${value}`,
    name: phrase({ field, op, value }),
  })

  // What the dropdown offers for the current search.
  const { field, text } = parseSearch(search)
  const q = text.toLowerCase()
  const options: Option[] = []
  if (!field)
    options.push(
      ...categoryOptions
        .filter((o) => !q || o.name.toLowerCase().includes(q))
        .map((o) => ({ id: o.id, name: o.name })),
    )
  if (
    !field &&
    text &&
    !categoryOptions.some((o) => o.name.toLowerCase() === q)
  )
    options.push({
      id: `${NEW_CATEGORY}${text}`,
      name: t`+ New category “${text}”`,
    })
  if (!field || field === 'from') {
    const suggested = [...senders, ...domains]
      .filter((a) => !q || a.includes(q))
      .slice(0, 8)
    options.push(...suggested.map((a) => newOption('from', 'contains', a)))
  }
  // Attachment types only when asked for ("attachment").
  if (field === 'attach')
    options.push(
      ...ATTACH_TYPES.filter((a) => !q || a.toLowerCase().includes(q)).map(
        (a) => newOption('attach', 'is', a),
      ),
    )
  if (text) {
    const typed: [EmailCondField, EmailCondOp][] = field
      ? field === 'attach'
        ? []
        : AI_FIELDS.includes(field)
          ? [
              [field, 'contains'],
              [field, 'about'],
            ]
          : [[field, 'contains']]
      : [
          ['from', 'contains'],
          ['to', 'contains'],
          ['subject', 'contains'],
          ['subject', 'about'],
          ['body', 'contains'],
          ['body', 'about'],
          ['attname', 'contains'],
        ]
    for (const [f, op] of typed)
      if (!options.some((o) => o.id === `${NEW}${f}|${op}|${text}`))
        options.push(newOption(f, op, text))
  }

  const value: Option[] = [
    ...categoryOptions.filter((o) => categories.includes(String(o.id))),
    ...conds
      .filter((c) => c.value.trim())
      .map((c) => ({ id: `${COND}${c.id}`, name: phrase(c) })),
  ]

  const onChange = (selected: Option[]) => {
    const ids = selected.map((o) => String(o.id))
    const fresh = ids.find((id) => id.startsWith(NEW_CATEGORY))
    if (fresh) {
      setDraft({ description: '', label: fresh.slice(NEW_CATEGORY.length) })
      setSearch('')
      return
    }
    const nextCategories = ids.filter((id) => categoryIds.includes(id))
    const kept = conds.filter((c) => ids.includes(`${COND}${c.id}`))
    const added = ids
      .filter((id) => id.startsWith(NEW))
      .map((id, i) => {
        const [, f, op, ...rest] = id.split('|')
        return {
          field: f as EmailCondField,
          id: `c${Date.now()}${i}`,
          op: op as EmailCondOp,
          value: rest.join('|'),
        }
      })
      .filter(
        (n) =>
          !kept.some(
            (c) =>
              c.field === n.field &&
              c.op === n.op &&
              c.value.toLowerCase() === n.value.toLowerCase(),
          ),
      )
    const nextConds = [...kept, ...added]
    patch({
      emailCategories: nextCategories,
      emailConditions: nextConds,
      // A removed custom category is forgotten.
      emailCustomCategories: customs.filter((c) =>
        nextCategories.includes(c.id),
      ),
      // No All/Any switch: every chip must match.
      emailMatchMode: 'all',
      ...legacyFields(nextConds),
    })
    setSearch('')
  }

  /** Updates one custom category on the step, whatever else changed meanwhile (tuning ends after ~30 s). */
  const patchCustom = (id: string, change: Partial<CustomCategory>) =>
    setNodes((nodes) =>
      nodes.map((n) => {
        if (n.id !== node.id) return n
        const list = (
          Array.isArray(n.data?.emailCustomCategories)
            ? n.data.emailCustomCategories
            : []
        ) as CustomCategory[]
        return {
          ...n,
          data: {
            ...n.data,
            emailCustomCategories: list.map((c) =>
              c.id === id ? { ...c, ...change } : c,
            ),
          },
        }
      }),
    )

  const createCategory = () => {
    if (!draft) return
    const label = draft.label.trim()
    const description = draft.description.trim()
    const slug = label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
    const id = `custom:${slug || 'category'}-${Date.now().toString(36)}`
    patch({
      emailCategories: [...categories, id],
      emailCustomCategories: [
        ...customs,
        {
          description,
          id,
          label,
          status: 'preparing',
        } satisfies CustomCategory,
      ],
      emailMatchMode: 'all',
    })
    setDraft(null)
    tuneEmailCategory(label, description)
      .then((tuned) =>
        patchCustom(id, {
          error: undefined,
          excludes: tuned.excludes,
          question: tuned.question,
          status: 'ready',
          threshold: tuned.threshold,
        }),
      )
      .catch((error: Error) =>
        patchCustom(id, { error: error.message, status: 'failed' }),
      )
  }

  const categoryNames = categoryOptions
    .filter((o) => categories.includes(String(o.id)))
    .map((o) => o.name)
    .join(` ${t`or`} `)
  const joined = conds
    .filter((c) => c.value.trim())
    .map(phrase)
    .join(` ${t`and`} `)
  const summary =
    categories.length && joined
      ? t`Pick up only ${categoryNames} emails where ${joined}.`
      : categories.length
        ? t`Pick up only ${categoryNames} emails.`
        : joined
          ? t`Pick up emails where ${joined}.`
          : t`Every new email starts a request.`

  return (
    <>
      <PanelCard
        description={t`Choose categories (AI reads the subject and the mail content), senders, words or attachments. Type "from:", "to:", "subject:" or "body:" to narrow it down; anything you type can be added. All of them must match. Leave empty to pick up every email.`}
        title={t`Email categories`}
      >
        <Combobox
          aria-label={t`Email categories and conditions`}
          options={options}
          placeholder={t`Search categories, senders or type a word...`}
          search={search}
          searchPlaceholder={t`e.g. invoice, from: @supplier.com, subject: INV`}
          value={value}
          variant='multiple'
          clearable
          searchable
          onChange={onChange}
          onSearch={setSearch}
        />
        {draft && (
          <div className='flex flex-col gap-2 rounded-lg border border-gray-5 bg-gray-1 p-3'>
            <span className='text-13 font-semibold text-gray-13'>
              {t`New category`}
            </span>
            <InputText
              aria-label={t`Category name`}
              placeholder={t`e.g. Delivery delay`}
              value={draft.label}
              onChange={(label) => setDraft({ ...draft, label })}
            />
            <InputText
              aria-label={t`What counts as this category`}
              placeholder={t`Describe it in a sentence, e.g. A customer says their order has not arrived yet.`}
              value={draft.description}
              autoFocus
              onChange={(description) => setDraft({ ...draft, description })}
            />
            <span className='text-12 text-gray-10'>
              {t`AI writes sample emails and learns this category in about half a minute. Until then it checks the mail against your description.`}
            </span>
            <div className='flex justify-end gap-2'>
              <Button
                color='gray'
                label={t`Cancel`}
                size='md'
                variant='ghost'
                onClick={() => setDraft(null)}
              />
              <Button
                label={t`Create category`}
                size='md'
                disabled={
                  !draft.label.trim() || draft.description.trim().length < 10
                }
                onClick={createCategory}
              />
            </div>
          </div>
        )}
        <PlainWords>{summary}</PlainWords>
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
