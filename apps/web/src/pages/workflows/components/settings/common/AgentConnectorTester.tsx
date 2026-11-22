import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import type { FormulaInput, ToolTestResult } from '@/api/v6/agentTools'
import Button from '@/components/base/button/Button'
import InputText from '@/components/base/inputs/InputText'
import {
  sampleDefaults,
  sampleInputs,
  showValue,
} from '../../../utils/agentConnectorToolsModel'

interface Props {
  kind: 'agent' | 'http'
  tool: { inputs: FormulaInput[] }
  /** Web services: the administrator switched live testing on. */
  liveEnabled?: boolean
  /** `go` false shows what would happen without calling anything; true really calls (a web service) or asks (an agent). */
  onTest: (
    inputs: Record<string, unknown> | undefined,
    go: boolean,
  ) => Promise<ToolTestResult>
}

/**
 * Try a web-service or agent tool on sample values. "Show the request" never calls anything. "Call the service for real" makes one
 * real call and only works when an administrator allowed live testing; "Ask the agent" makes a real run and uses model tokens.
 */
export default function AgentConnectorTester({
  kind,
  liveEnabled,
  tool,
  onTest,
}: Props) {
  const { t } = useLingui()
  const [text, setText] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<null | ToolTestResult>(null)
  const [problem, setProblem] = useState('')
  const value = (name: string) => text[name] ?? sampleDefaults(tool)[name] ?? ''

  const run = async (go: boolean) => {
    const typed = sampleInputs(
      tool,
      Object.fromEntries(tool.inputs.map((i) => [i.name, value(i.name)])),
    )
    setResult(null)
    setProblem(typed.error ?? '')
    if (typed.error) return
    setBusy(true)
    try {
      setResult(await onTest(typed.inputs, go))
    } catch {
      setProblem(t`The test could not run. Try again.`)
    } finally {
      setBusy(false)
    }
  }

  const preview = result?.preview
  const sec = preview?.secret
  const secretField = sec?.field ?? ''
  const secretConnector = sec?.connector ?? ''
  const secretSentAs = sec?.sent_as ?? ''
  const secretLine = sec
    ? t`Secret ${secretField} of ${secretConnector}, sent as ${secretSentAs}`
    : ''
  return (
    <div
      className='space-y-2 rounded-lg border border-gray-3 p-2.5'
      data-testid='connector-tester'
    >
      <div className='text-12 font-medium text-gray-12'>{t`Try it`}</div>
      <p className='text-11 text-gray-9'>
        {kind === 'http'
          ? t`Type sample values and look at the request the tool would make. A web service cannot be tried without calling it, so the real call only works when an administrator has allowed it. A secret is never shown.`
          : t`Type sample values and look at what the other agent would receive. Asking it for real runs that agent once and uses model tokens.`}
      </p>
      {tool.inputs.map((i) => (
        <InputText
          key={i.name}
          label={`${i.name}${i.required === false ? ` (${t`optional`})` : ''}`}
          value={value(i.name)}
          onChange={(v) => setText((prev) => ({ ...prev, [i.name]: v }))}
        />
      ))}
      <div className='flex flex-wrap gap-2'>
        <Button
          data-testid='connector-test-preview'
          loading={busy}
          size='sm'
          variant='outline'
          label={
            kind === 'http' ? t`Show the request` : t`Show what it receives`
          }
          onClick={() => void run(false)}
        />
        <Button
          data-testid='connector-test-go'
          disabled={kind === 'http' && liveEnabled === false}
          loading={busy}
          size='sm'
          label={
            kind === 'http' ? t`Call the service for real` : t`Ask the agent`
          }
          onClick={() => void run(true)}
        />
      </div>
      {kind === 'http' && liveEnabled === false ? (
        <p className='text-11 text-gray-9' data-testid='connector-live-off'>
          {t`Calling the real service is switched off for this account. An administrator can allow it in the web service settings above.`}
        </p>
      ) : null}
      {problem ? <p className='text-11 text-red-11'>{problem}</p> : null}
      {result && !result.valid ? (
        <div
          className='space-y-0.5 text-11 text-red-11'
          data-testid='connector-test-invalid'
        >
          {(result.issues ?? []).map((i, k) => (
            <p key={k}>
              {i.path ? `${i.path}: ` : ''}
              {i.message}
            </p>
          ))}
        </div>
      ) : null}
      {result?.valid && preview && !preview.error ? (
        <div
          className='space-y-1 rounded-lg bg-gray-2 p-2 font-mono text-11 text-gray-12'
          data-testid='connector-test-preview-box'
        >
          {preview.method && preview.url ? (
            <div>
              {preview.method} {preview.url}
            </div>
          ) : null}
          {Object.entries(preview.headers ?? {}).map(([k, v]) => (
            <div key={k}>
              {k}: {v}
            </div>
          ))}
          {secretLine ? <div>{secretLine}</div> : null}
          {preview.body != null ? (
            <div>{JSON.stringify(preview.body)}</div>
          ) : null}
          {preview.agent ? (
            <div>
              {preview.agent}: {JSON.stringify(preview.inputs)}
            </div>
          ) : null}
        </div>
      ) : null}
      {result?.blocked ? (
        <p
          className='text-amber-11 text-11'
          data-testid='connector-test-blocked'
        >
          {result.error}
        </p>
      ) : null}
      {result?.valid && result.ran ? (
        <div className='space-y-1.5' data-testid='connector-test-result'>
          {result.ok ? (
            <div className='rounded-lg bg-green-2 p-2'>
              {Object.entries(result.result ?? {}).map(([k, v]) => (
                <div className='flex gap-2 text-12' key={k}>
                  <span className='text-gray-10'>{k}</span>
                  <span
                    className='font-medium text-gray-12'
                    data-testid={`connector-test-value-${k}`}
                  >
                    {showValue(v)}
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <p
              className='rounded-lg bg-red-2 p-2 text-12 text-red-11'
              data-testid='connector-test-error'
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
      {result?.valid && !result.ran && result.error && !result.blocked ? (
        <p className='text-11 text-red-11'>{result.error}</p>
      ) : null}
    </div>
  )
}
