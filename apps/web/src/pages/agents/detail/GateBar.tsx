import { useLingui } from '@lingui/react/macro'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  agentEvaluationApi,
  agentEvaluationKeys,
} from '@/api/v6/agentEvaluation'
import {
  getPublishReadiness,
  publishAgentVersion,
  type ReadinessAction,
  readinessKey,
} from '@/api/v6/agentReadiness'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import Skeleton from '@/components/base/Skeleton'
import cn from '@/utils/cn'

interface Props {
  /** The person may publish (needs `edit`). */
  canPublish: boolean
  slug: string
  onGoToTab: (tab: string) => void
  /** Called after a publish so the page can refresh what it shows. */
  onPublished?: () => void
}

/**
 * The one place that answers "can I publish?". State, headline and reasons
 * come from `GET publish-readiness` as they are; the bar never works out a
 * reason itself.
 */
export default function GateBar({
  canPublish,
  slug,
  onGoToTab,
  onPublished,
}: Props) {
  const { t } = useLingui()
  const client = useQueryClient()
  const readiness = useQuery({
    queryKey: readinessKey(slug),
    retry: false,
    queryFn: () => getPublishReadiness(slug),
  })
  const publish = useMutation({
    mutationFn: (versionId: string) => publishAgentVersion(versionId),
    onSettled: async () => {
      await client.invalidateQueries({ queryKey: readinessKey(slug) })
    },
    onSuccess: () => onPublished?.(),
  })
  // "Run the evaluation" starts the run itself (the same POST as the
  // Evaluation tab's "Run all cases"), then opens that tab to show progress.
  const runEvaluation = useMutation({
    mutationFn: () => agentEvaluationApi.start(slug, {}),
    onSettled: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: agentEvaluationKeys.all(slug) }),
        client.invalidateQueries({ queryKey: readinessKey(slug) }),
      ])
      onGoToTab('evaluation')
    },
  })
  const actionLabels: Record<ReadinessAction, string> = {
    add_cases: t`Add test cases`,
    fix_cases: t`See what went wrong`,
    run_evaluation: t`Run the evaluation`,
  }

  if (readiness.isLoading)
    return (
      <div aria-busy='true' data-testid='agent-gate-loading'>
        <Skeleton className='h-12' />
      </div>
    )

  if (readiness.isError || !readiness.data)
    return (
      <div
        className='flex flex-wrap items-center justify-between gap-2 rounded-xl border border-gray-4 bg-surface-muted p-3 text-13 text-gray-11'
        data-state='unknown'
        data-testid='agent-gate-bar'
      >
        <span>{t`Could not check whether this agent is ready to publish.`}</span>
        <Button
          color='gray'
          label={t`Try again`}
          size='sm'
          variant='outline'
          onClick={() => void readiness.refetch()}
        />
      </div>
    )

  const r = readiness.data
  const green = r.state !== 'blocked'
  const versionId = r.version?.id
  const firstAction = r.reasons.find((x) => x.action)?.action ?? null

  return (
    <div className='space-y-2'>
      {!r.gateEnabled ? (
        <div
          className='flex items-start gap-2 rounded-xl border border-orange-4 bg-orange-2 p-3 text-12 text-orange-11'
          data-testid='agent-gate-off'
          role='note'
        >
          <Icon
            className='mt-0.5 size-4 shrink-0'
            name='lucide:triangle-alert'
          />
          <span>
            {t`Checking before publishing is off for this agent: changes can go live without an evaluation. An administrator can turn it on in the Agent Builder settings.`}
          </span>
        </div>
      ) : null}

      <div
        data-state={r.state}
        data-testid='agent-gate-bar'
        className={cn(
          'flex flex-wrap items-start justify-between gap-3 rounded-xl border p-3',
          green
            ? 'border-green-4 bg-green-2 text-green-11'
            : 'border-red-4 bg-red-2 text-red-11',
        )}
      >
        <div className='min-w-0 space-y-1'>
          <div className='flex items-center gap-1.5 text-13 font-medium'>
            <Icon
              className='size-4 shrink-0'
              name={green ? 'lucide:circle-check' : 'lucide:circle-x'}
            />
            <span>{r.headline}</span>
          </div>
          {r.reasons.length > 0 ? (
            <ul className='list-disc space-y-0.5 pl-6 text-12'>
              {r.reasons.map((reason) => (
                <li key={`${reason.code}-${reason.text}`}>{reason.text}</li>
              ))}
            </ul>
          ) : null}
          {publish.isError ? (
            <p className='text-12 text-red-11' role='alert'>
              {t`It was not published. Nothing went live. See the reasons above, or try again.`}
            </p>
          ) : null}
        </div>

        <div className='flex flex-wrap items-center gap-2'>
          {r.state === 'blocked' ? (
            <>
              <Button
                color='gray'
                loading={runEvaluation.isPending}
                size='sm'
                variant='outline'
                label={
                  firstAction ? actionLabels[firstAction] : t`Go to evaluation`
                }
                onClick={() =>
                  firstAction === 'run_evaluation' && canPublish
                    ? runEvaluation.mutate()
                    : onGoToTab('evaluation')
                }
              />
              {canPublish ? (
                <Button label={t`Publish`} size='sm' disabled />
              ) : null}
            </>
          ) : null}
          {r.state === 'passing' && canPublish && versionId ? (
            <Button
              disabled={!r.canPublish}
              icon='lucide:rocket'
              label={t`Publish`}
              loading={publish.isPending}
              size='sm'
              onClick={() => publish.mutate(versionId)}
            />
          ) : null}
          {r.state === 'published' ? (
            <Button
              color='gray'
              label={t`Use this agent`}
              size='sm'
              variant='outline'
              onClick={() => onGoToTab('use')}
            />
          ) : null}
        </div>
      </div>
    </div>
  )
}
