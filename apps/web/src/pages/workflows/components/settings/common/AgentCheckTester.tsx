import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import {
  agentChecksApi,
  type Check,
  type CheckTestResult,
} from '@/api/v6/agentChecks'
import Button from '@/components/base/button/Button'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputTextarea from '@/components/base/inputs/InputTextarea'
import cn from '@/utils/cn'

interface Props {
  check: Check
  slug: string
}

const show = (v: unknown) =>
  v === null || v === undefined || v === ''
    ? '(empty)'
    : typeof v === 'string'
      ? v
      : JSON.stringify(v)

/** Run the check as it is now (saved or not) on a past run, a saved test case or a pasted answer, and read why it passed or failed. */
export default function AgentCheckTester({ check, slug }: Props) {
  const { t } = useLingui()
  const samples = useQuery({
    queryKey: ['agent-builder', 'checks-samples', slug],
    retry: false,
    staleTime: 30_000,
    queryFn: () => agentChecksApi.samples(slug),
  })
  const [sample, setSample] = useState<string>('')
  const [pasted, setPasted] = useState('')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<CheckTestResult | null>(null)
  const [error, setError] = useState('')

  const options = [
    ...(samples.data?.runs ?? []).map((r) => ({
      id: `run:${r.id}`,
      name: `${t`Run`} ${r.started_at?.slice(0, 16).replace('T', ' ') ?? ''} (${r.outcome ?? r.status})`,
    })),
    ...(samples.data?.test_cases ?? [])
      .filter((c) => c.has_output)
      .map((c) => ({
        id: `case:${c.id}`,
        name: `${t`Test case`} ${c.test_set} / ${c.name}`,
      })),
    { id: 'paste', name: t`Paste an answer (JSON)` },
  ]

  const run = async () => {
    setBusy(true)
    setError('')
    setResult(null)
    try {
      const body: Parameters<typeof agentChecksApi.test>[1] = { check }
      if (sample === 'paste') {
        try {
          body.output = JSON.parse(pasted)
        } catch {
          setError(t`That is not valid JSON.`)
          return
        }
      } else if (sample.startsWith('run:')) body.run_id = sample.slice(4)
      else if (sample.startsWith('case:')) body.test_case_id = sample.slice(5)
      setResult(await agentChecksApi.test(slug, body))
    } catch {
      setError(t`The test could not be run. Try again.`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      className='space-y-2 rounded-lg border border-gray-3 p-2.5'
      data-testid='agent-check-tester'
    >
      <div className='text-12 font-medium text-gray-12'>{t`Test this check`}</div>
      <InputSelect
        options={options}
        placeholder={t`Choose something to test on`}
        value={options.find((o) => o.id === sample) ?? null}
        onChange={(v) => setSample(v ? String(v.id) : '')}
      />
      {sample === 'paste' ? (
        <InputTextarea
          data-testid='agent-check-paste'
          minRows={4}
          value={pasted}
          onChange={setPasted}
        />
      ) : null}
      <Button
        disabled={!sample || busy}
        label={t`Run test`}
        loading={busy}
        size='sm'
        variant='outline'
        onClick={run}
      />
      {error ? <p className='text-11 text-red-11'>{error}</p> : null}
      {result ? (
        <div
          data-testid='agent-check-test-result'
          className={cn(
            'space-y-1 rounded-lg px-2.5 py-2 text-12',
            result.passed ? 'bg-green-2 text-green-11' : 'bg-red-2 text-red-11',
          )}
        >
          <div className='font-medium'>
            {result.outcome === 'passed'
              ? t`Passed`
              : result.outcome === 'skipped'
                ? t`Does not apply`
                : result.outcome === 'failed'
                  ? t`Failed`
                  : t`Could not be checked`}
          </div>
          <div className='whitespace-pre-line'>
            {result.sample_problem || result.explanation}
          </div>
          {result.evidence?.length ? (
            <ul className='space-y-0.5 text-11'>
              {result.evidence.map((row, i) => (
                <li key={i}>
                  <span className='font-medium'>{row.where}</span>
                  {': '}
                  {row.values
                    .map((v) =>
                      v.error
                        ? `${v.label}: ${v.error}`
                        : `${v.label} = ${show(v.value)}`,
                    )
                    .join('; ')}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
