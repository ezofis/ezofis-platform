import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useState } from 'react'
import {
  agentEvaluationApi,
  agentEvaluationKeys,
  type CaseResult,
  type EvalCaseRow,
  type Evaluation,
} from '@/api/v6/agentEvaluation'
import Badge from '@/components/base/Badge'
import Button from '@/components/base/button/Button'
import Skeleton from '@/components/base/Skeleton'
import { isFailedRow, sortRows, SUGGESTION_TABS } from './evaluationModel'
import useEvalErrorText from './useEvalErrorText'

const show = (v: unknown) =>
  v == null ? '–' : typeof v === 'string' ? v : JSON.stringify(v, null, 2)

/** The agent's own reasons and summary, when its answer has them (shown as plain text before the raw answer). */
const plainAnswer = (v: unknown): { reasons: string[]; summary: string } => {
  if (!v || typeof v !== 'object' || Array.isArray(v))
    return { reasons: [], summary: '' }
  const o = v as Record<string, unknown>
  const reasons = Array.isArray(o.reasons)
    ? o.reasons.filter((r): r is string => typeof r === 'string' && !!r.trim())
    : []
  return {
    reasons,
    summary: typeof o.summary === 'string' ? o.summary : '',
  }
}

/** Per-case results of one evaluation: wrong cases first, each with "Why?" and a way to Try it. */
export default function EvalResults({
  evaluation,
  slug,
}: {
  evaluation: Evaluation
  slug: string
}) {
  const { t } = useLingui()
  const [open, setOpen] = useState<null | string>(null)
  const labels: Record<CaseResult, string> = {
    different: t`Different`,
    error: t`Did not run`,
    not_run: t`Not run`,
    right: t`Right`,
  }
  const colors = {
    different: 'red',
    error: 'orange',
    not_run: 'gray',
    right: 'green',
  } as const
  const rows = sortRows(evaluation.cases)
  if (!rows.length) return null

  const runsText = (row: EvalCaseRow) => {
    const right = row.runsRight
    const runs = row.runs
    return runs > 1 ? t`${right} of ${runs} runs right` : ''
  }

  return (
    <ul
      aria-label={t`Results per case`}
      className='divide-y divide-gray-4 border-t border-gray-4'
      data-testid='eval-results'
    >
      {rows.map((row) => (
        <li
          className='py-3'
          data-result={row.result}
          data-testid={`eval-row-${row.caseId}`}
          key={row.caseId}
        >
          <div className='flex items-start gap-3'>
            <Badge color={colors[row.result]} label={labels[row.result]} />
            <div className='min-w-0 flex-1'>
              <div className='flex flex-wrap items-center gap-x-2 gap-y-1'>
                <span className='text-13 leading-5 font-medium text-gray-13'>
                  {row.name}
                </span>
                {row.important ? (
                  <Badge color='violet' label={t`Important`} />
                ) : null}
              </div>
              {open === row.caseId ? null : (
                <p className='mt-0.5 text-12 leading-4 text-gray-10'>
                  {row.whyShort}
                  {runsText(row) ? ` � ${runsText(row)}` : ''}
                </p>
              )}
            </div>
            <div className='flex shrink-0 items-center gap-3'>
              {isFailedRow(row) ? (
                <Link
                  className='text-12 text-primary-11 hover:underline'
                  data-testid={`eval-try-${row.caseId}`}
                  params={{ slug, tab: 'try' }}
                  search={{ case: row.caseId }}
                  to='/agents/$slug/$tab'
                >
                  {t`Try it`}
                </Link>
              ) : null}
              {row.result !== 'not_run' ? (
                <Button
                  color='gray'
                  data-testid={`eval-why-toggle-${row.caseId}`}
                  label={open === row.caseId ? t`Hide` : t`Why?`}
                  size='xs'
                  variant='outline'
                  onClick={() =>
                    setOpen((v) => (v === row.caseId ? null : row.caseId))
                  }
                />
              ) : null}
            </div>
          </div>
          {open === row.caseId ? (
            <div className='mt-3 rounded-lg border border-gray-4 bg-gray-2 p-3'>
              <CaseWhy
                caseId={row.caseId}
                evaluationId={evaluation.id}
                slug={slug}
              />
            </div>
          ) : null}
        </li>
      ))}
    </ul>
  )
}

/** The plain "why" of one case (design 3.4 step 3); the suggestion is never applied for the person. */
function CaseWhy({
  caseId,
  evaluationId,
  slug,
}: {
  caseId: string
  evaluationId: string
  slug: string
}) {
  const { t } = useLingui()
  const errorText = useEvalErrorText()
  const why = useQuery({
    queryKey: agentEvaluationKeys.why(slug, evaluationId, caseId),
    retry: false,
    queryFn: () => agentEvaluationApi.why(slug, evaluationId, caseId),
  })
  if (why.isLoading) return <Skeleton className='h-16' />
  if (why.isError || !why.data)
    return (
      <p className='text-12 text-red-11' role='alert'>
        {errorText(why.error)}
      </p>
    )
  const w = why.data
  const tab = w.suggestion?.tab ?? ''
  return (
    <div className='space-y-2 text-13' data-testid={`eval-why-${caseId}`}>
      <p className='font-medium text-gray-13'>{w.summary}</p>
      {w.reasons.filter((r) => r !== w.summary).length ? (
        <ul className='list-disc space-y-0.5 pl-5 text-gray-11'>
          {w.reasons
            .filter((r) => r !== w.summary)
            .map((r) => (
              <li key={r}>{r}</li>
            ))}
        </ul>
      ) : null}
      {(() => {
        const plain = plainAnswer(w.got)
        return plain.summary || plain.reasons.length ? (
          <div
            className='space-y-1 rounded-md border border-gray-4 bg-surface p-2 text-12 text-gray-12'
            data-testid='eval-why-plain'
          >
            <div className='text-gray-10'>{t`What the agent said`}</div>
            {plain.summary ? <p>{plain.summary}</p> : null}
            {plain.reasons.length ? (
              <ul className='list-disc space-y-0.5 pl-5'>
                {plain.reasons.map((r) => (
                  <li key={r}>{r}</li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null
      })()}
      <details>
        <summary className='cursor-pointer text-12 text-gray-11 hover:text-gray-12'>
          {t`Show the full answer`}
        </summary>
        <div className='mt-1 grid gap-2 sm:grid-cols-2'>
          <div>
            <div className='text-12 text-gray-10'>{t`Expected`}</div>
            <pre className='rounded-md border border-gray-4 bg-surface p-2 text-12 whitespace-pre-wrap text-gray-12'>
              {show(w.expected)}
            </pre>
          </div>
          <div>
            <div className='text-12 text-gray-10'>{t`The agent answered`}</div>
            <pre className='rounded-md border border-gray-4 bg-surface p-2 text-12 whitespace-pre-wrap text-gray-12'>
              {show(w.got)}
            </pre>
          </div>
        </div>
      </details>
      {w.steps.length ? (
        <details>
          <summary className='cursor-pointer text-12 text-gray-11 hover:text-gray-12'>
            {t`What the agent did, step by step`}
          </summary>
          <ol className='mt-1 list-decimal space-y-0.5 pl-5 text-12 text-gray-11'>
            {w.steps.map((s, i) => (
              <li key={`${i}-${s}`}>{s}</li>
            ))}
          </ol>
        </details>
      ) : null}
      {w.suggestion ? (
        <div
          className='flex flex-wrap items-center gap-2 rounded-md border border-primary-4 bg-primary-2 p-2 text-12 text-primary-12'
          data-testid='eval-suggestion'
        >
          <span className='flex-1'>{w.suggestion.text}</span>
          {SUGGESTION_TABS.includes(tab) ? (
            <Link
              className='text-primary-11 hover:underline'
              data-testid='eval-suggestion-link'
              params={{ slug, tab }}
              to='/agents/$slug/$tab'
            >
              {t`Open that tab`}
            </Link>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
