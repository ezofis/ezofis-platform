import { useLingui } from '@lingui/react/macro'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import {
  agentEvaluationApi,
  agentEvaluationKeys,
} from '@/api/v6/agentEvaluation'
import { type ReadinessAction, readinessKey } from '@/api/v6/agentReadiness'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import Skeleton from '@/components/base/Skeleton'
import cn from '@/utils/cn'
import useAgentPublish from './useAgentPublish'

interface Props {
  /** The person may publish (needs `edit`). */
  canPublish: boolean
  slug: string
  /** Show the Publish button here. The agent page shows it in its header instead. */
  showPublish?: boolean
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
  showPublish = true,
  slug,
  onGoToTab,
  onPublished,
}: Props) {
  const { t } = useLingui()
  const client = useQueryClient()
  const { publish, readiness } = useAgentPublish(slug, onPublished)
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
    add_cases: t`Fix it`,
    fix_cases: t`Fix it`,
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
  // Published and nothing to warn about: no element at all, so no empty gap above the tabs.
  if (r.state === 'published' && r.gateEnabled) return null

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

      {r.state === 'published' ? null : (
        <div
          data-state={r.state}
          data-testid='agent-gate-bar'
          className={cn(
            'flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border px-4 py-2.5',
            green
              ? 'border-green-5 bg-green-2 text-green-11'
              : 'border-orange-5 bg-yellow-2 text-gray-13',
          )}
        >
          <Icon
            className={cn('size-5 shrink-0', !green && 'text-orange-11')}
            name={green ? 'lucide:circle-check' : 'lucide:triangle-alert'}
          />
          <span className='text-13 font-semibold'>{r.headline}</span>
          {r.reasons.length > 0 ? (
            <ul className='flex flex-wrap gap-2'>
              {r.reasons.map((reason) => (
                <li
                  className='rounded-md border border-orange-6 bg-surface px-2 py-0.5 text-12 font-normal text-gray-12'
                  key={`${reason.code}-${reason.text}`}
                >
                  {reason.text}
                </li>
              ))}
            </ul>
          ) : null}

          <div className='ml-auto flex flex-wrap items-center gap-3'>
            {publish.isError ? (
              <p className='text-12 text-red-11' role='alert'>
                {t`It was not published. Nothing went live. See the reasons above, or try again.`}
              </p>
            ) : null}
            {r.state === 'blocked' ? (
              <>
                <button
                  disabled={runEvaluation.isPending}
                  type='button'
                  className={cn(
                    'text-13 font-semibold text-orange-12 underline transition-opacity hover:opacity-80 active:opacity-60 disabled:opacity-50',
                  )}
                  onClick={() =>
                    firstAction === 'run_evaluation' && canPublish
                      ? runEvaluation.mutate()
                      : onGoToTab('evaluation')
                  }
                >
                  {firstAction
                    ? actionLabels[firstAction]
                    : t`Go to evaluation`}
                </button>
                {canPublish && showPublish ? (
                  <Button label={t`Publish`} size='sm' disabled />
                ) : null}
              </>
            ) : null}
            {r.state === 'passing' && canPublish && versionId && showPublish ? (
              <Button
                disabled={!r.canPublish}
                icon='lucide:rocket'
                label={t`Publish`}
                loading={publish.isPending}
                size='sm'
                onClick={() => publish.mutate(versionId)}
              />
            ) : null}
          </div>
        </div>
      )}
    </div>
  )
}
