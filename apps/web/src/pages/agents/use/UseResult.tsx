import { useLingui } from '@lingui/react/macro'
import { Link } from '@tanstack/react-router'
import type { UseMappingRow } from '@/api/v6/agentUse'

interface Props {
  inputs: UseMappingRow[]
  notes: string[]
  outputs: UseMappingRow[]
  /** One plain sentence: what was made or changed. */
  title: string
  workflowId: string
  steps?: string[]
  unmapped?: { input: string; message: string }[]
}

/**
 * What a Use-it call did, as the server reported it: the steps, which form
 * fields feed the agent and which receive its answer, and the notes to check.
 * The link opens the workflow in the editor (the answer's `editorUrl`).
 */
export default function UseResult({
  inputs,
  notes,
  outputs,
  steps,
  title,
  unmapped,
  workflowId,
}: Props) {
  const { t } = useLingui()
  return (
    <div
      className='animate-in fade-in space-y-2 rounded-lg border border-green-4 bg-green-2 p-3 text-13 text-gray-12'
      data-testid='use-result'
      role='status'
    >
      <p className='font-medium text-green-11'>{title}</p>
      {steps?.length ? (
        <p data-testid='use-result-steps'>{steps.join(' → ')}</p>
      ) : null}
      {inputs.length ? (
        <div>
          <p className='text-12 font-semibold text-gray-11'>{t`The agent reads`}</p>
          <ul className='list-inside list-disc'>
            {inputs.map((row) => (
              <li key={`${row.name}-${row.target}`}>
                {row.name}: {row.label}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {outputs.length ? (
        <div>
          <p className='text-12 font-semibold text-gray-11'>{t`The agent fills in`}</p>
          <ul className='list-inside list-disc'>
            {outputs.map((row) => (
              <li key={`${row.name}-${row.target}`}>
                {row.label} ({row.name})
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {unmapped?.length ? (
        <ul
          className='list-inside list-disc text-orange-11'
          data-testid='use-unmapped'
        >
          {unmapped.map((u) => (
            <li key={u.input}>{u.message}</li>
          ))}
        </ul>
      ) : null}
      {notes.length ? (
        <ul className='list-inside list-disc text-gray-11'>
          {notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      ) : null}
      <Link
        className='inline-block text-13 font-medium text-primary-11 hover:underline'
        data-testid='use-open-editor'
        params={{ workflowId }}
        to='/workflow-builder/$workflowId'
      >
        {t`Open in the workflow editor`}
      </Link>
    </div>
  )
}
