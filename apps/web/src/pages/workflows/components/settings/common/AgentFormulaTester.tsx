import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import type { FormulaTool, ToolTestResult } from '@/api/v6/agentTools'
import Button from '@/components/base/button/Button'
import InputText from '@/components/base/inputs/InputText'
import {
  sampleDefaults,
  sampleInputs,
  showValue,
} from '../../../utils/agentToolsModel'

interface Props {
  tool: FormulaTool
  onTest: (
    tool: FormulaTool,
    inputs?: Record<string, unknown>,
  ) => Promise<ToolTestResult>
}

/** Try the tool as it is now (saved or not) on sample inputs. The answer is the one a real run gets. */
export default function AgentFormulaTester({ tool, onTest }: Props) {
  const { t } = useLingui()
  const [text, setText] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<null | ToolTestResult>(null)
  const [problem, setProblem] = useState('')
  const value = (name: string) => text[name] ?? sampleDefaults(tool)[name] ?? ''

  const run = async () => {
    const typed = sampleInputs(
      tool,
      Object.fromEntries(tool.inputs.map((i) => [i.name, value(i.name)])),
    )
    setResult(null)
    setProblem(typed.error ?? '')
    if (typed.error) return
    setBusy(true)
    try {
      setResult(await onTest(tool, typed.inputs))
    } catch {
      setProblem(t`The test could not run. Try again.`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      className='space-y-2 rounded-lg border border-gray-3 p-2.5'
      data-testid='formula-tester'
    >
      <div className='text-12 font-medium text-gray-12'>{t`Try it`}</div>
      <p className='text-11 text-gray-9'>{t`Type sample values and run the tool as it is now, saved or not. It gives the same answer a real run gets.`}</p>
      {tool.inputs.map((i) => (
        <InputText
          key={i.name}
          label={`${i.name}${i.required === false ? ` (${t`optional`})` : ''}`}
          value={value(i.name)}
          onChange={(v) => setText((prev) => ({ ...prev, [i.name]: v }))}
        />
      ))}
      <Button
        data-testid='formula-test-run'
        label={t`Run the tool`}
        loading={busy}
        size='sm'
        onClick={() => void run()}
      />
      {problem ? <p className='text-11 text-red-11'>{problem}</p> : null}
      {result && !result.valid ? (
        <div
          className='space-y-0.5 text-11 text-red-11'
          data-testid='formula-test-invalid'
        >
          {(result.issues ?? []).map((i, k) => (
            <p key={k}>
              {i.path ? `${i.path}: ` : ''}
              {i.message}
            </p>
          ))}
        </div>
      ) : null}
      {result?.valid && result.ran ? (
        <div className='space-y-1.5' data-testid='formula-test-result'>
          {result.ok ? (
            <div className='rounded-lg bg-green-2 p-2'>
              {Object.entries(result.result ?? {}).map(([k, v]) => (
                <div className='flex gap-2 text-12' key={k}>
                  <span className='text-gray-10'>{k}</span>
                  <span
                    className='font-medium text-gray-12'
                    data-testid={`formula-test-value-${k}`}
                  >
                    {showValue(v)}
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <p
              className='rounded-lg bg-red-2 p-2 text-12 text-red-11'
              data-testid='formula-test-error'
            >
              {result.error}
            </p>
          )}
          {(result.explanation ?? []).length ? (
            <ul className='list-disc space-y-0.5 pl-4 text-11 text-gray-10'>
              {(result.explanation ?? []).map((e, k) => (
                <li key={k}>{e}</li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
