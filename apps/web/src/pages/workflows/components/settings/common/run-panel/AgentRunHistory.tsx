import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { agentRunPanelApi, type HistoryRow } from '@/api/v6/agentRunPanel'
import Button from '@/components/base/button/Button'
import { runPanelKeys } from '../../../../hooks/useAgentRunPanel'

type Props = {
  /** Hand out the run in view so its row is marked. */
  openId?: string
  slug: string
  onOpen: (id: string) => void
}

/** The agent's most recent runs, from any editor and from tickets. Opening one shows its trace and result; nothing is re-run. */
export default function AgentRunHistory({ openId, slug, onOpen }: Props) {
  const { t } = useLingui()
  const history = useQuery({
    enabled: Boolean(slug),
    queryKey: runPanelKeys.history(slug),
    staleTime: 10_000,
    queryFn: () => agentRunPanelApi.getHistory(slug, 15),
    // While a run is still going, check again so it turns Finished without a reload.
    refetchInterval: (q) =>
      q.state.data?.some((r) => r.status === 'running' || r.status === 'queued')
        ? 3000
        : false,
  })
  const rows = history.data ?? []
  const statusText = (s: string) =>
    ({
      cancelled: t`Stopped`,
      failed: t`Failed`,
      queued: t`Waiting`,
      review: t`Needs review`,
      running: t`Running`,
      succeeded: t`Finished`,
    })[s] ?? s
  const who = (r: HistoryRow) =>
    r.mine ? t`You` : r.actor ? r.actor : t`A teammate`
  const kind = (r: HistoryRow) =>
    r.onTicket ? t`Ticket` : r.isTest ? t`Test run` : t`Run`

  return (
    <div className='space-y-1.5' data-testid='run-history'>
      <div className='text-12 font-medium text-gray-12'>{t`Recent runs`}</div>
      {history.isLoading ? (
        <p className='text-11 text-gray-9'>{t`Loading...`}</p>
      ) : null}
      {history.isError ? (
        <p className='text-11 text-red-11'>{t`The run history could not be loaded.`}</p>
      ) : null}
      {!history.isLoading && !history.isError && rows.length === 0 ? (
        <p className='text-11 text-gray-9'>{t`This agent has not been run yet.`}</p>
      ) : null}
      {rows.map((r) => (
        <div
          className={`flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 ${r.id === openId ? 'border-primary-7' : 'border-gray-4'}`}
          data-testid='history-row'
          key={r.id}
        >
          <div className='min-w-0 text-12 text-gray-12'>
            <span className='font-medium'>{statusText(r.status)}</span>
            {r.outcome ? (
              <span className='text-gray-10'> · {r.outcome}</span>
            ) : null}
            <div className='text-11 text-gray-10'>
              {r.startedAt ? new Date(r.startedAt).toLocaleString() : ''} ·{' '}
              {kind(r)} · {who(r)}
            </div>
          </div>
          <Button
            color='gray'
            label={t`View`}
            size='sm'
            variant='outline'
            onClick={() => onOpen(r.id)}
          />
        </div>
      ))}
    </div>
  )
}
