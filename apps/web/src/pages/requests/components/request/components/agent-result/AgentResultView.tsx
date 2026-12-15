import { Icon } from '@iconify/react'
import { useLingui } from '@lingui/react/macro'
import { useId, useMemo, useState } from 'react'
import type { AgentRunEnvelope } from '@/api/v6/agentRuns'
import Button from '@/components/base/button/Button'
import cn from '@/utils/cn'
import {
  buildCompareRows,
  buildSections,
  formatScalar,
  humanize,
  isEmptyValue,
  isPlainObject,
  normaliseWarnings,
  type ResultColumn,
  type ResultField,
  rowDiffers,
  type StatusMap,
  toneForStatus,
  variantTitle,
} from './agentResultModel'
import StatusChip from './StatusChip'

type Props = {
  className?: string
  /** A retry is running: the button waits. */
  retrying?: boolean
  run: AgentRunEnvelope
  /** Output JSON Schema with x-display hints; without it the layout is inferred. */
  schema?: SchemaLike
  statusMap?: StatusMap | null
  /** Editable tables write to the ticket form: this opens it. */
  onOpenForm?: () => void
  /** Shows a Retry button in the failed-step box; the caller decides when a retry is allowed (see canRetryAgentStep). */
  onRetry?: () => void
}

type SchemaLike = Parameters<typeof buildSections>[0]

const Dash = () => <span className='text-gray-8'>—</span>

type RenderCtx = {
  currency?: string | null
  no: string
  statusMap?: StatusMap | null
  yes: string
}

const Cell = ({
  ctx,
  format,
  value,
  warn,
}: {
  ctx: RenderCtx
  format?: string
  value: unknown
  warn?: boolean
}) => {
  if (typeof value === 'boolean') {
    return (
      <span className={cn(value && warn && 'font-medium text-orange-11')}>
        {value ? ctx.yes : ctx.no}
      </span>
    )
  }
  if (value === null || value === undefined || value === '') return <Dash />
  if (format === 'status') {
    return (
      <StatusChip
        chip={{
          label: formatScalar(value, 'status'),
          tone: toneForStatus(value, ctx.statusMap),
        }}
      />
    )
  }
  if (isPlainObject(value) || Array.isArray(value)) {
    return <span>{JSON.stringify(value)}</span>
  }
  return (
    <span className='break-words'>
      {formatScalar(value, format, { currency: ctx.currency })}
    </span>
  )
}

const EvidenceQuote = ({ value }: { value: Record<string, unknown> }) => {
  const { t } = useLingui()
  const page = value.page
  return (
    <figure className='border-l-2 border-gray-5 pl-3 text-12 text-gray-11'>
      <blockquote className='italic'>{String(value.quote ?? '')}</blockquote>
      <figcaption className='mt-0.5 text-gray-9'>
        {String(value.doc_id ?? '')}
        {page !== null && page !== undefined ? ` · ${t`page`} ${page}` : ''}
      </figcaption>
    </figure>
  )
}

const DataTable = ({
  caption,
  columns,
  ctx,
  rows,
}: {
  caption: string
  columns: ResultColumn[]
  ctx: RenderCtx
  rows: unknown[]
}) => {
  const objs = rows.filter(isPlainObject)
  return (
    <div className='overflow-x-auto rounded-lg border border-gray-4'>
      <table className='w-full min-w-[32rem] border-collapse text-13'>
        <caption className='sr-only'>{caption}</caption>
        <thead className='bg-gray-2 text-left text-12 text-gray-11'>
          <tr>
            {columns.map((c) => (
              <th
                className='px-3 py-2 font-medium'
                key={c.path}
                scope='col'
                style={c.width ? { width: `${c.width}%` } : undefined}
              >
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {objs.map((row, i) => {
            const evidence = isPlainObject(row.evidence) ? row.evidence : null
            return (
              <RowWithEvidence
                columns={columns}
                ctx={ctx}
                evidence={evidence?.quote ? evidence : null}
                key={i}
                row={row}
              />
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

const RowWithEvidence = ({
  columns,
  ctx,
  evidence,
  row,
}: {
  columns: ResultColumn[]
  ctx: RenderCtx
  evidence: Record<string, unknown> | null
  row: Record<string, unknown>
}) => (
  <>
    <tr className={cn('align-top', !evidence && 'border-t border-gray-3')}>
      {columns.map((c) => (
        <td className='border-t border-gray-3 px-3 py-2' key={c.path}>
          <Cell ctx={ctx} format={c.format} value={row[c.path]} />
        </td>
      ))}
    </tr>
    {evidence ? (
      <tr>
        <td className='px-3 pb-2' colSpan={columns.length}>
          <EvidenceQuote value={evidence} />
        </td>
      </tr>
    ) : null}
  </>
)

const Variants = ({
  columns,
  ctx,
  items,
  label,
}: {
  columns: ResultColumn[]
  ctx: RenderCtx
  items: unknown[]
  label: string
}) => {
  const { t } = useLingui()
  const base = useId()
  const [active, setActive] = useState(0)
  const [compare, setCompare] = useState(false)
  const objs = items.filter(isPlainObject)
  const compareRows = useMemo(
    () => buildCompareRows(objs, columns),
    [objs, columns],
  )
  const selected = objs[Math.min(active, objs.length - 1)]
  if (objs.length === 0) return null
  return (
    <div>
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <div aria-label={label} className='flex flex-wrap gap-1' role='tablist'>
          {objs.map((item, i) => (
            <button
              aria-controls={`${base}-panel`}
              aria-selected={!compare && i === active}
              id={`${base}-tab-${i}`}
              key={i}
              role='tab'
              type='button'
              className={cn(
                'rounded-lg border px-3 py-1.5 text-13 font-medium transition-colors focus-visible:outline-2 focus-visible:outline-primary-8',
                !compare && i === active
                  ? 'border-primary-8 bg-primary-2 text-primary-11'
                  : 'border-gray-4 text-gray-11 hover:bg-gray-2',
              )}
              onClick={() => {
                setCompare(false)
                setActive(i)
              }}
            >
              {variantTitle(item, i)}
            </button>
          ))}
        </div>
        {objs.length > 1 ? (
          <Button
            aria-pressed={compare}
            label={compare ? t`Single view` : t`Compare`}
            size='sm'
            variant='outline'
            onClick={() => setCompare((v) => !v)}
          />
        ) : null}
      </div>
      <div
        aria-labelledby={compare ? undefined : `${base}-tab-${active}`}
        className='mt-3'
        id={`${base}-panel`}
        role={compare ? undefined : 'tabpanel'}
      >
        {compare ? (
          <div className='overflow-x-auto rounded-lg border border-gray-4'>
            <table className='w-full min-w-[24rem] border-collapse text-13'>
              <caption className='sr-only'>{`${label} · ${t`Compare`}`}</caption>
              <thead className='bg-gray-2 text-left text-12 text-gray-11'>
                <tr>
                  <th className='px-3 py-2 font-medium' scope='col'>
                    {t`Field`}
                  </th>
                  {objs.map((item, i) => (
                    <th className='px-3 py-2 font-medium' key={i} scope='col'>
                      {variantTitle(item, i)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {compareRows.map((row) => (
                  <tr
                    data-differs={rowDiffers(row) ? 'true' : undefined}
                    key={row.key}
                    className={cn(
                      'border-t border-gray-3',
                      rowDiffers(row) && 'bg-orange-2',
                    )}
                  >
                    <th className='px-3 py-2 text-left font-medium' scope='row'>
                      {row.label}
                      {rowDiffers(row) ? (
                        <span className='sr-only'> ({t`differs`})</span>
                      ) : null}
                    </th>
                    {row.values.map((v, i) => (
                      <td className='px-3 py-2' key={i}>
                        <Cell
                          ctx={ctx}
                          value={v}
                          format={
                            columns.find((c) => c.path === row.key)?.format
                          }
                        />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : selected ? (
          <dl className='grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-2'>
            {(columns.length ? columns : buildCompareRows([selected], [])).map(
              (c) => {
                const path = 'path' in c ? c.path : c.key
                return (
                  <div key={path}>
                    <dt className='text-12 text-gray-10'>{c.label}</dt>
                    <dd className='text-13 text-gray-13'>
                      <Cell
                        ctx={ctx}
                        format={'format' in c ? c.format : undefined}
                        value={selected[path]}
                      />
                    </dd>
                  </div>
                )
              },
            )}
          </dl>
        ) : null}
      </div>
    </div>
  )
}

const FieldBlock = ({
  ctx,
  field,
  hideTitle,
  onOpenForm,
}: {
  ctx: RenderCtx
  field: ResultField
  /** The section heading already says it: keep the label for screen readers only. */
  hideTitle?: boolean
  onOpenForm?: () => void
}) => {
  const { t } = useLingui()
  const { value } = field
  const arr = Array.isArray(value) ? value : []
  const header = (
    <div className='mb-1.5 flex items-center justify-between gap-2'>
      <h4
        className={cn(
          'flex items-center gap-1.5 text-13 font-medium',
          field.warning ? 'text-orange-11' : 'text-gray-12',
          hideTitle && 'sr-only',
        )}
      >
        {field.warning ? (
          <Icon className='size-4' icon='lucide:triangle-alert' aria-hidden />
        ) : null}
        {field.label}
      </h4>
      {field.editable && onOpenForm ? (
        <button
          className='ml-auto text-12 font-medium text-primary-11 underline-offset-2 hover:underline focus-visible:underline'
          type='button'
          onClick={onOpenForm}
        >
          {t`Edit in the form`}
        </button>
      ) : null}
    </div>
  )

  switch (field.kind) {
    case 'table':
      return (
        <div>
          {header}
          {arr.length === 0 ? (
            <p className='text-13 text-gray-10'>{t`None`}</p>
          ) : (
            <DataTable
              caption={field.label}
              columns={field.columns}
              ctx={ctx}
              rows={arr}
            />
          )}
        </div>
      )
    case 'variants':
      return (
        <div>
          {header}
          <Variants
            columns={field.columns}
            ctx={ctx}
            items={arr}
            label={field.label}
          />
        </div>
      )
    case 'chips':
      return (
        <div>
          {header}
          {arr.length === 0 ? (
            <p className='text-13 text-gray-10'>{t`None`}</p>
          ) : (
            <ul className='flex flex-wrap gap-1.5'>
              {arr.map((v, i) => (
                <li key={i}>
                  <span
                    className={cn(
                      'inline-flex rounded-full px-2 py-0.5 text-12 font-medium',
                      field.ruleIds
                        ? 'bg-gray-3 font-mono text-gray-12'
                        : field.warning
                          ? 'bg-orange-3 text-orange-11'
                          : 'bg-primary-3 text-primary-11',
                    )}
                  >
                    {String(v)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )
    case 'list':
      return (
        <div>
          {header}
          <ul className='list-disc space-y-1 pl-5 text-13 text-gray-12'>
            {arr.map((v, i) => (
              <li key={i}>
                {isPlainObject(v) ? <ReasonItem item={v} /> : String(v)}
              </li>
            ))}
          </ul>
        </div>
      )
    case 'kv':
      return (
        <div>
          {header}
          {isPlainObject(value) ? (
            <dl className='grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-2'>
              {Object.entries(value).map(([k, v]) => (
                <div key={k}>
                  <dt className='text-12 text-gray-10'>{humanize(k)}</dt>
                  <dd className='text-13 break-words text-gray-13'>
                    <Cell ctx={ctx} value={v} />
                  </dd>
                </div>
              ))}
            </dl>
          ) : null}
        </div>
      )
    case 'evidence':
      return (
        <div>
          {header}
          {isPlainObject(value) ? <EvidenceQuote value={value} /> : <Dash />}
        </div>
      )
    case 'text':
      return (
        <div>
          {header}
          {isEmptyValue(value) ? (
            <Dash />
          ) : (
            <p className='text-13 leading-relaxed whitespace-pre-wrap text-gray-12'>
              {String(value)}
            </p>
          )}
        </div>
      )
    default:
      return null
  }
}

/** One cited reason: text, a rule id chip and its quote. */
const ReasonItem = ({ item }: { item: Record<string, unknown> }) => {
  const text = typeof item.text === 'string' ? item.text : null
  if (text === null) return <span>{JSON.stringify(item)}</span>
  return (
    <span>
      {text}
      {typeof item.rule_id === 'string' ? (
        <span className='ml-2 inline-flex rounded bg-gray-3 px-1.5 font-mono text-12 text-gray-12'>
          {item.rule_id}
        </span>
      ) : null}
      {isPlainObject(item.ref) && item.ref.quote ? (
        <span className='mt-1 block'>
          <EvidenceQuote value={item.ref} />
        </span>
      ) : null}
    </span>
  )
}

const WarningsBlock = ({ run }: { run: AgentRunEnvelope }) => {
  const { t } = useLingui()
  const warnings = normaliseWarnings(run)
  if (warnings.length === 0) return null
  return (
    <section
      aria-label={t`Warnings and holds`}
      className='rounded-lg border border-orange-4 bg-orange-2 p-3'
    >
      <h3 className='mb-2 flex items-center gap-1.5 text-13 font-semibold text-orange-11'>
        <Icon className='size-4' icon='lucide:triangle-alert' aria-hidden />
        {t`Warnings and holds`} ({warnings.length})
      </h3>
      <ul className='space-y-1.5'>
        {warnings.map((w, i) => (
          <li className='flex flex-wrap items-baseline gap-2 text-13' key={i}>
            <span
              className={cn(
                'rounded px-1.5 py-0.5 text-12 font-medium',
                w.level === 'error'
                  ? 'bg-red-3 text-red-11'
                  : 'bg-orange-3 text-orange-11',
              )}
            >
              {w.level === 'error' ? t`Error` : t`Warning`}
            </span>
            {w.ruleId ? (
              <code className='rounded bg-gray-3 px-1.5 text-12 text-gray-12'>
                {w.ruleId}
              </code>
            ) : null}
            <span className='min-w-0 text-gray-12'>{w.message}</span>
            {w.path ? (
              <span className='text-12 text-gray-9'>({w.path})</span>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  )
}

/**
 * Schema-driven view of one generic agent run: a result of any agent, drawn
 * from its output schema and display hints. Legacy Qualify/Quote tabs do not
 * use it.
 */
const AgentResultView = ({
  className,
  retrying,
  run,
  schema,
  statusMap,
  onOpenForm,
  onRetry,
}: Props) => {
  const { t } = useLingui()
  const sections = useMemo(
    () => buildSections(schema, run.output),
    [schema, run.output],
  )
  const ctx: RenderCtx = {
    currency: run.display?.currency,
    no: t`No`,
    statusMap,
    yes: t`Yes`,
  }

  if (run.status === 'queued' || run.status === 'running') {
    return (
      <div
        aria-live='polite'
        role='status'
        className={cn(
          'flex items-center gap-2 p-4 text-13 text-gray-11',
          className,
        )}
      >
        <Icon
          className='size-4 animate-spin'
          icon='lucide:loader-circle'
          aria-hidden
        />
        {run.status === 'queued'
          ? t`Waiting to start…`
          : t`The agent is working…`}
      </div>
    )
  }

  if (run.status === 'failed') {
    return (
      <div className={cn('space-y-3', className)}>
        <div
          className='rounded-lg border border-red-4 bg-red-2 p-3 text-13 text-red-11'
          role='alert'
        >
          <p className='font-semibold'>{t`The agent could not finish this step.`}</p>
          {run.error ? (
            <p className='mt-1 break-words text-red-11'>{run.error}</p>
          ) : null}
          {onRetry ? (
            <div className='mt-3'>
              <Button
                color='gray'
                disabled={retrying}
                icon='lucide:refresh-cw'
                label={t`Retry`}
                loading={retrying}
                size='sm'
                variant='outline'
                onClick={onRetry}
              />
            </div>
          ) : null}
        </div>
        <WarningsBlock run={run} />
      </div>
    )
  }

  if (run.status === 'review') {
    const rejected = run.review?.errors ?? []
    return (
      <div className={cn('space-y-3', className)}>
        <div
          className='rounded-lg border border-orange-4 bg-orange-2 p-3 text-13 text-orange-11'
          role='status'
        >
          <p className='font-semibold'>
            {t`The result did not pass the checks, so a person needs to review it.`}
          </p>
          {run.review?.repairs ? (
            <p className='mt-1'>
              {t`Automatic repair attempts`}: {run.review.repairs}
            </p>
          ) : null}
        </div>
        {rejected.length === 0 ? null : <WarningsBlock run={run} />}
      </div>
    )
  }

  return (
    <div className={cn('space-y-5', className)}>
      <WarningsBlock run={run} />
      {sections.length === 0 ? (
        <p className='text-13 text-gray-10'>{t`This run returned no details.`}</p>
      ) : null}
      {sections.map((section) => {
        // Consecutive plain values share one grid; blocks stand on their own.
        const groups: Array<
          | { fields: ResultField[]; kind: 'scalars' }
          | { field: ResultField; kind: 'block' }
        > = []
        for (const f of section.fields) {
          if (f.kind === 'scalar') {
            const last = groups[groups.length - 1]
            if (last?.kind === 'scalars') last.fields.push(f)
            else groups.push({ fields: [f], kind: 'scalars' })
          } else groups.push({ field: f, kind: 'block' })
        }
        return (
          <section
            aria-label={section.title}
            className='space-y-3 rounded-lg border border-gray-4 bg-surface p-4'
            key={section.title}
          >
            <h3 className='text-14 font-semibold text-gray-13'>
              {section.title}
            </h3>
            {groups.map((g, i) =>
              g.kind === 'scalars' ? (
                <dl
                  className='grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-2'
                  key={i}
                >
                  {g.fields.map((f) => (
                    <div key={f.key}>
                      <dt className='text-12 text-gray-10'>{f.label}</dt>
                      <dd
                        className={cn(
                          'text-13 text-gray-13',
                          f.hint.headline && 'text-15 font-semibold',
                        )}
                      >
                        <Cell
                          format={f.format}
                          value={f.value}
                          warn={f.warning}
                          ctx={{
                            ...ctx,
                            currency: f.hint.currency ?? ctx.currency,
                          }}
                        />
                      </dd>
                    </div>
                  ))}
                </dl>
              ) : (
                <FieldBlock
                  ctx={ctx}
                  field={g.field}
                  hideTitle={g.field.label === section.title}
                  key={g.field.key}
                  onOpenForm={onOpenForm}
                />
              ),
            )}
          </section>
        )
      })}
    </div>
  )
}

export default AgentResultView
