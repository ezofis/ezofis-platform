import type { Node } from '@xyflow/react'
import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import { agentBuilderApi } from '@/api/v6/agentBuilder'
import Button from '@/components/base/button/Button'
import showToast from '@/components/base/toast/showToast'
import { useAgentBuilderStatus } from '../../../hooks/useAgentBuilder'
import useAgentNode from '../../agent/useAgentNode'

const TERMINAL = new Set(['succeeded', 'failed', 'review', 'cancelled'])

/** Runs the selected agent on sample files. Never writes to a request. */
export default function AgentTestRun({ node }: { node: Node }) {
  const { t } = useLingui()
  const { agent, versionId } = useAgentNode(node)
  const status = useAgentBuilderStatus()
  const fileRef = useRef<HTMLInputElement>(null)
  const [files, setFiles] = useState<File[]>([])
  const [starting, setStarting] = useState(false)
  const [runId, setRunId] = useState<string | null>(null)

  const run = useQuery({
    enabled: Boolean(runId),
    queryKey: ['agent-builder', 'run', runId],
    queryFn: () => agentBuilderApi.getRun(runId!),
    refetchInterval: (q) => {
      const s = String((q.state.data?.run as any)?.status || '')
      return TERMINAL.has(s) ? false : 1500
    },
  })

  const canRun =
    status.data?.features.testRun !== false &&
    status.data?.permissions.includes('create')

  const start = async () => {
    setStarting(true)
    try {
      const uploaded = files.length
        ? await agentBuilderApi.uploadTestFiles(files)
        : []
      const started = await agentBuilderApi.startTestRun({
        agentSlug: agent.agentSlug,
        overrides: {
          nodeNote: agent.inputs?.nodeNote || undefined,
          validatorSeverity: agent.validatorOverrides,
        },
        source: {
          blobPaths: uploaded.map((f) => f.blobPath),
          kind: 'sample_files',
        },
        versionId,
      })
      setRunId(started.runId)
    } catch {
      showToast({
        message: t`The test run could not start.`,
        variant: 'error',
      })
    } finally {
      setStarting(false)
    }
  }

  if (!agent.agentSlug || !canRun) return null

  return (
    <div className='space-y-2.5 rounded-xl border border-gray-4 bg-surface p-3.5'>
      <div className='text-13 font-medium text-gray-12'>{t`Test run`}</div>
      <p className='text-11 text-gray-9'>
        {t`Runs the agent on sample files. Nothing is written to any request.`}
      </p>
      <input
        accept='.pdf,.eml,.msg,.txt,.docx,.xlsx,.csv,image/*'
        aria-label={t`Sample files`}
        className='block w-full text-12 text-gray-11 file:mr-2 file:rounded-lg file:border-0 file:bg-gray-3 file:px-3 file:py-1.5 file:text-12'
        ref={fileRef}
        type='file'
        multiple
        onChange={(e) => setFiles(Array.from(e.target.files || []))}
      />
      <Button
        color='primary'
        icon='lucide:play'
        loading={starting || (Boolean(runId) && run.isFetching && !run.data)}
        size='sm'
        variant='outline'
        onClick={start}
      >
        {t`Run test`}
      </Button>
      {run.data ? (
        <TestRunResult record={run.data.record} run={run.data.run} />
      ) : null}
    </div>
  )
}

/**
 * Read-only result of a test run. Fallback renderer (status, outcome, a
 * key/value list and tables); P2-G's schema-driven view replaces it once
 * merged.
 */
export function TestRunResult({
  record,
  run,
}: {
  record?: Record<string, unknown> | null
  run?: Record<string, unknown> | null
}) {
  const { t } = useLingui()
  const data = (run || record || {}) as Record<string, any>
  const output = (data.output || {}) as Record<string, unknown>
  const scalars = Object.entries(output).filter(
    ([, v]) => v === null || typeof v !== 'object',
  )
  const tables = Object.entries(output).filter(
    ([, v]) => Array.isArray(v) && v.length > 0 && typeof v[0] === 'object',
  ) as Array<[string, Array<Record<string, unknown>>]>
  return (
    <div className='space-y-2 rounded-xl border border-gray-4 bg-surface p-3'>
      <div className='flex flex-wrap items-center gap-2 text-12'>
        <span className='rounded-full bg-gray-3 px-2 py-0.5 font-medium text-gray-12'>
          {String(data.status || '')}
        </span>
        {data.outcome ? (
          <span className='rounded-full bg-primary-3 px-2 py-0.5 font-medium text-primary-11'>
            {String(data.outcome)}
          </span>
        ) : null}
        {data.error ? (
          <span className='text-red-10'>
            {String(data.error?.message ?? data.error)}
          </span>
        ) : null}
      </div>
      {scalars.length > 0 ? (
        <dl className='grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-12'>
          {scalars.map(([k, v]) => (
            <div className='contents' key={k}>
              <dt className='text-gray-9'>{k}</dt>
              <dd className='break-words text-gray-12'>{String(v ?? '')}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {tables.map(([name, rows]) => {
        const cols = Object.keys(rows[0]).filter(
          (c) => typeof rows[0][c] !== 'object',
        )
        return (
          <div className='overflow-x-auto' key={name}>
            <div className='mb-1 text-12 font-medium text-gray-11'>{name}</div>
            <table className='w-full text-11'>
              <thead>
                <tr>
                  {cols.map((c) => (
                    <th className='px-1.5 py-1 text-left text-gray-9' key={c}>
                      {c}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row, i) => (
                  <tr className='border-t border-gray-3' key={i}>
                    {cols.map((c) => (
                      <td className='px-1.5 py-1 text-gray-12' key={c}>
                        {String(row[c] ?? '')}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      })}
      {scalars.length === 0 && tables.length === 0 ? (
        <p className='text-12 text-gray-9 italic'>{t`No output yet.`}</p>
      ) : null}
    </div>
  )
}
