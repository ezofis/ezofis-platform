import { useLingui } from '@lingui/react/macro'
import { useMemo, useState } from 'react'
import {
  agentDataApi,
  AgentDataIssues,
  type VariantTestResult,
} from '@/api/v6/agentData'
import Button from '@/components/base/button/Button'
import { splitList, type TextRow } from '../../../utils/agentDataModel'

interface Props {
  otherTables: string[]
  rows: TextRow[]
  slug: string
  tableName: string
}

/** TEST: run the rules on a base quote you paste, with the rules as they are on screen (saved or not), and say why a rule was skipped. */
export default function AgentVariantTest({
  otherTables,
  rows,
  slug,
  tableName,
}: Props) {
  const { t } = useLingui()
  const [open, setOpen] = useState(false)
  const [price, setPrice] = useState(otherTables[0] ?? '')
  const [variant, setVariant] = useState('2')
  const [lines, setLines] = useState('')
  const [facts, setFacts] = useState<Record<string, boolean>>({})
  const [result, setResult] = useState<VariantTestResult | null>(null)
  const [problems, setProblems] = useState<string[]>([])
  const [busy, setBusy] = useState(false)

  const factNames = useMemo(
    () =>
      [
        ...new Set(
          rows.flatMap((r) =>
            splitList(`${r.requires_facts ?? ''} ${r.forbids_facts ?? ''}`),
          ),
        ),
      ].sort(),
    [rows],
  )

  const run = async () => {
    setBusy(true)
    setProblems([])
    setResult(null)
    try {
      setResult(
        await agentDataApi.variantTest(slug, {
          facts,
          lines_text: lines,
          price_table: price,
          rows: rows as never,
          table: tableName,
          variant: Number(variant) || 2,
        }),
      )
    } catch (e) {
      setProblems(
        e instanceof AgentDataIssues
          ? e.issues.map((i) => i.message)
          : [t`The test could not run.`],
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      className='space-y-2 rounded-lg border border-gray-3 p-2.5'
      data-testid='agent-variant-test'
    >
      <button
        className='text-13 font-medium text-gray-12'
        type='button'
        onClick={() => setOpen(!open)}
      >
        {open ? '▾ ' : '▸ '}
        {t`Test the rules`}
      </button>
      {open ? (
        <div className='space-y-2'>
          <p className='text-11 text-gray-9'>
            {t`Paste the lines of a base quote: code, category, quantity, unit price (one line each, separated by tabs or commas).`}
          </p>
          <textarea
            aria-label={t`Base quote lines`}
            className='h-24 w-full rounded-md border border-gray-4 p-2 font-mono text-12'
            data-testid='vt-lines'
            value={lines}
            onChange={(e) => setLines(e.target.value)}
          />
          <div className='flex flex-wrap items-center gap-2'>
            <label className='text-12 text-gray-11'>
              {t`Price table`}{' '}
              <select
                className='rounded-md border border-gray-4 px-1 py-1 text-12'
                data-testid='vt-price'
                value={price}
                onChange={(e) => setPrice(e.target.value)}
              >
                <option value=''>{t`Choose…`}</option>
                {otherTables.map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </label>
            <label className='text-12 text-gray-11'>
              {t`Option number`}{' '}
              <input
                className='w-14 rounded-md border border-gray-4 px-1.5 py-1 text-12'
                value={variant}
                onChange={(e) => setVariant(e.target.value)}
              />
            </label>
          </div>
          {factNames.length ? (
            <div className='flex flex-wrap gap-3'>
              {factNames.map((f) => (
                <label
                  className='flex items-center gap-1 text-12 text-gray-11'
                  key={f}
                >
                  <input
                    checked={!!facts[f]}
                    type='checkbox'
                    onChange={(e) =>
                      setFacts({ ...facts, [f]: e.target.checked })
                    }
                  />
                  {f}
                </label>
              ))}
            </div>
          ) : null}
          <Button
            data-testid='vt-run'
            disabled={busy || !lines.trim() || !price}
            label={busy ? t`Testing…` : t`TEST`}
            size='xs'
            onClick={() => void run()}
          />
          {problems.length ? (
            <ul
              className='list-disc pl-4 text-12 text-red-10'
              data-testid='vt-problems'
              role='alert'
            >
              {problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          ) : null}
          {result ? (
            <div className='space-y-1.5 text-12' data-testid='vt-result'>
              <p
                className={
                  result.status === 'generated'
                    ? 'font-medium text-green-11'
                    : 'font-medium text-orange-11'
                }
              >
                {result.status === 'generated'
                  ? t`An option was built.`
                  : t`No option applies.`}{' '}
                {result.reason}
              </p>
              {result.lines.length ? (
                <ul className='space-y-0.5'>
                  {result.lines.map((l, i) => (
                    <li className='text-gray-12' key={i}>
                      {l.qty} × {l.code}
                      {l.description ? ` – ${l.description}` : ''} @{' '}
                      {l.unit_price}
                    </li>
                  ))}
                </ul>
              ) : null}
              {result.applied.map((a) => (
                <p className='text-green-11' key={a.key}>
                  {t`Applied`}: {a.title || a.key}
                  {a.rule_ids.length ? ` (${a.rule_ids.join(', ')})` : ''}
                </p>
              ))}
              {result.skipped_readable.map((s) => (
                <p
                  className='text-gray-10'
                  data-testid='vt-skipped'
                  key={s.key}
                >
                  {t`Skipped`}: {s.title || s.key} – {s.why}
                </p>
              ))}
              {result.unused_facts.length ? (
                <p className='text-gray-9'>
                  {t`No rule uses these facts`}:{' '}
                  {result.unused_facts.join(', ')}
                </p>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
