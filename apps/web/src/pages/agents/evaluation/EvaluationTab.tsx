import { plural } from '@lingui/core/macro'
import { useLingui } from '@lingui/react/macro'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { agentDraftApi } from '@/api/v6/agentDraft'
import {
  agentEvaluationApi,
  agentEvaluationKeys,
  type EvalRunBody,
  type Evaluation,
  type EvaluationState,
  toEvalError,
} from '@/api/v6/agentEvaluation'
import { readinessKey } from '@/api/v6/agentReadiness'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import InputSegmentedControl from '@/components/base/inputs/InputSegmentedControl'
import Skeleton from '@/components/base/Skeleton'
import AgentActivityList from '@/pages/requests/components/request/components/agent-result/AgentActivityList'
import cn from '@/utils/cn'
import type { AgentTabProps } from '../detail/tabs'
import useAgentsModule from '../useAgentsModule'
import EvalCases from './EvalCases'
import EvalGuide from './EvalGuide'
import EvalMeters from './EvalMeters'
import EvalResults from './EvalResults'
import { isRunning, progressPercent } from './evaluationModel'
import useEvalErrorText from './useEvalErrorText'

type Target = 'draft' | 'published'

const POLL_MS = 2000

/**
 * The Evaluation tab (design 3.3 and 3.4): the gate, not the playground. The
 * meters against the account's pass rules, the test sets and cases, a run of
 * every case (or one set, or one case) on the draft or the published version, progress,
 * the result per case with "Why?", and a way to Try it on a wrong case.
 * Every number, rule and sentence comes from the evaluation API.
 */
export default function EvaluationTab({ slug }: AgentTabProps) {
  const { t } = useLingui()
  const client = useQueryClient()
  const module = useAgentsModule()
  const errorText = useEvalErrorText()
  // Cases and results carry the draft's text: they need `edit`. Readiness
  // and the list of evaluations need only `view`.
  const canEdit = module.can('edit')
  const [target, setTarget] = useState<Target>('draft')
  const [activeId, setActiveId] = useState<null | string>(null)
  const [startError, setStartError] = useState<null | {
    cases: string[]
    text: string
  }>(null)

  const readiness = useQuery({
    queryKey: agentEvaluationKeys.readiness(slug),
    retry: false,
    queryFn: () => agentEvaluationApi.readiness(slug),
  })
  const latest = useQuery({
    queryKey: agentEvaluationKeys.latest(slug),
    retry: false,
    queryFn: () => agentEvaluationApi.list(slug, 1),
    refetchInterval: (q) =>
      !canEdit && isRunning(q.state.data?.[0]) ? POLL_MS : false,
  })
  const evaluationId = activeId ?? latest.data?.[0]?.id ?? ''
  const detail = useQuery({
    enabled: canEdit && Boolean(evaluationId),
    queryKey: agentEvaluationKeys.evaluation(slug, evaluationId),
    retry: false,
    queryFn: () => agentEvaluationApi.get(slug, evaluationId),
    refetchInterval: (q) => (isRunning(q.state.data) ? POLL_MS : false),
  })
  const history = useQuery({
    enabled: canEdit,
    queryKey: [...agentEvaluationKeys.all(slug), 'history'],
    retry: false,
    staleTime: 60 * 1000,
    queryFn: () => agentDraftApi.getHistory(slug),
  })
  const live = history.data?.find((v) => v.live)
  const versionId = target === 'published' ? live?.id : undefined
  const estimate = useQuery({
    enabled: canEdit && (target === 'draft' || Boolean(versionId)),
    queryKey: agentEvaluationKeys.estimate(slug, versionId ?? 'draft'),
    retry: false,
    queryFn: () => agentEvaluationApi.estimate(slug, { versionId }),
  })

  const evaluation: Evaluation | undefined =
    detail.data ?? (canEdit ? undefined : latest.data?.[0])
  const running = isRunning(evaluation)

  // When a run ends, the gate may change: refresh readiness here and in the gate bar.
  const lastState = useRef<EvaluationState | undefined>(undefined)
  useEffect(() => {
    const now = evaluation?.state
    if (lastState.current === 'running' && now && now !== 'running') {
      void client.invalidateQueries({
        queryKey: agentEvaluationKeys.readiness(slug),
      })
      void client.invalidateQueries({
        queryKey: agentEvaluationKeys.latest(slug),
      })
      void client.invalidateQueries({ queryKey: readinessKey(slug) })
    }
    lastState.current = now
  }, [client, evaluation?.state, slug])

  const start = useMutation({
    mutationFn: (body: EvalRunBody) => agentEvaluationApi.start(slug, body),
    onError: (e) =>
      setStartError({ cases: toEvalError(e).cases, text: errorText(e) }),
    onSuccess: async (e) => {
      setStartError(null)
      setActiveId(e.id)
      client.setQueryData(agentEvaluationKeys.evaluation(slug, e.id), e)
      await Promise.all([
        client.invalidateQueries({
          queryKey: agentEvaluationKeys.latest(slug),
        }),
        client.invalidateQueries({
          queryKey: agentEvaluationKeys.readiness(slug),
        }),
        client.invalidateQueries({ queryKey: readinessKey(slug) }),
      ])
    },
  })
  const cancel = useMutation({
    mutationFn: () => agentEvaluationApi.cancel(slug, evaluationId),
    onError: (e) => setStartError({ cases: [], text: errorText(e) }),
    onSuccess: (e) =>
      client.setQueryData(agentEvaluationKeys.evaluation(slug, e.id), e),
  })

  const estimateCases = estimate.data?.cases ?? 0
  const estimateCasesLabel = plural(estimateCases, {
    other: '# cases',
    one: '# case',
  })
  const estimateTime = estimate.data?.timeText ?? ''
  const estimateTokensRaw = estimate.data?.admin?.tokensTypical ?? null
  const estimateTokens =
    estimateTokensRaw == null ? null : estimateTokensRaw.toLocaleString()
  const versionNumber = evaluation?.version?.number ?? 0
  const runsDone = evaluation?.progress.done ?? 0
  const runsTotal = evaluation?.progress.total ?? 0

  // The run being done now: shown as the current step, so the wait looks alive even before the first run finishes.
  const currentRun = Math.min(runsDone + 1, runsTotal)

  const run = (scope: Pick<EvalRunBody, 'cases' | 'sets'> = {}) =>
    start.mutate({ versionId, ...scope })

  const targetOptions = [
    { id: 'draft', name: t`Your draft` },
    { id: 'published', name: t`Published version` },
  ]
  const stateText: Record<EvaluationState, string> = {
    cancelled: t`The evaluation was stopped. Nothing was published. Run it again.`,
    completed: t`The evaluation finished.`,
    failed: t`The evaluation stopped before it finished. Nothing was published. Run it again.`,
    running: t`Running the test cases...`,
    stopped: t`The evaluation stopped before it finished. Nothing was published. Run it again.`,
  }

  return (
    <div className='space-y-5' data-testid='evaluation-tab'>
      <EvalGuide
        cases={readiness.data?.meters?.cases.count ?? estimateCases}
        minimum={readiness.data?.meters?.cases.minimum ?? 5}
        passed={Boolean(readiness.data) && readiness.data?.state !== 'blocked'}
        ran={Boolean(evaluation)}
        running={running}
      />

      {canEdit ? (
        <EvalCases
          canEdit={canEdit}
          canRun={!running && !start.isPending}
          slug={slug}
          onRunCase={(caseId) => run({ cases: [caseId] })}
          onRunSet={(setId) => run({ sets: [setId] })}
        />
      ) : null}
      {/* Run */}
      <section
        aria-label={t`Run the evaluation`}
        className='space-y-3 rounded-xl border border-gray-4 bg-surface p-4'
      >
        {canEdit ? (
          <div className='flex flex-wrap items-center gap-x-3 gap-y-2'>
            <InputSegmentedControl
              className='w-72 max-w-full'
              options={targetOptions}
              variant='compact'
              value={
                targetOptions.find((o) => o.id === target) ?? targetOptions[0]
              }
              onChange={(o) => setTarget(o.id as Target)}
            />
            <Button
              className='ml-auto'
              color='primary'
              data-testid='eval-run-all'
              icon='lucide:play'
              label={t`Run all cases`}
              loading={start.isPending}
              disabled={
                running ||
                (target === 'published' && !live) ||
                estimate.data?.ready === false
              }
              onClick={() => run()}
            />
            {running ? (
              <Button
                color='gray'
                data-testid='eval-cancel'
                label={t`Stop`}
                loading={cancel.isPending}
                variant='outline'
                onClick={() => cancel.mutate()}
              />
            ) : null}
            {estimate.data ? (
              <span
                className='w-full text-12 text-gray-10'
                data-testid='eval-estimate'
              >
                {`${estimateCasesLabel}, ${estimateTime}`}
                {estimateTokens != null
                  ? ` · ${t`about ${estimateTokens} tokens (administrators only)`}`
                  : ''}
              </span>
            ) : null}
          </div>
        ) : (
          <p className='text-13 text-gray-10' data-testid='eval-read-only'>
            {t`You can see the results, not the test cases. Running an evaluation needs permission to edit this agent.`}
          </p>
        )}
        {canEdit && target === 'published' && history.data && !live ? (
          <p className='text-12 text-gray-10'>
            {t`This agent has no published version yet.`}
          </p>
        ) : null}
        {estimate.data?.problems.length ? (
          <ul
            className='list-disc pl-5 text-12 text-orange-11'
            data-testid='eval-problems'
          >
            {estimate.data.problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        ) : null}
        {startError ? (
          <div
            className='rounded-md border border-red-4 bg-red-2 p-2 text-13 text-red-12'
            data-testid='eval-start-error'
            role='alert'
          >
            <p>{startError.text}</p>
            {startError.cases.length ? (
              <p className='mt-1 text-12'>{startError.cases.join(', ')}</p>
            ) : null}
          </div>
        ) : null}

        {latest.isLoading || (canEdit && detail.isLoading) ? (
          <Skeleton className='h-10' />
        ) : evaluation ? (
          <div className='space-y-2' data-testid='eval-status'>
            <div className='flex flex-wrap items-center gap-2 border-t border-gray-4 pt-3 text-13 text-gray-12'>
              <span data-state={evaluation.state} data-testid='eval-state'>
                {stateText[evaluation.state]}
              </span>
              {evaluation.version ? (
                <span className='rounded-md bg-gray-3 px-1.5 py-0.5 text-12 text-gray-11'>
                  {evaluation.version.state === 'published'
                    ? t`Published version ${versionNumber}`
                    : t`Version ${versionNumber}`}
                </span>
              ) : null}
            </div>
            {running ? (
              <div className='space-y-3'>
                <AgentActivityList
                  icon='lucide:clipboard-check'
                  name={t`The evaluation`}
                  startedAt={evaluation.startedAt}
                  steps={[
                    {
                      kind: 'current',
                      label: runsTotal
                        ? t`Running test ${currentRun} of ${runsTotal}`
                        : t`Getting the test cases ready`,
                    },
                  ]}
                />
                <progress
                  aria-label={t`Progress`}
                  className='h-2 w-full animate-pulse overflow-hidden rounded-full bg-gray-3 [&::-moz-progress-bar]:bg-primary-9 [&::-webkit-progress-bar]:bg-gray-3 [&::-webkit-progress-value]:bg-primary-9'
                  data-testid='eval-progress'
                  max={100}
                  value={progressPercent(evaluation)}
                />
                <span className='text-12 text-gray-10'>
                  {t`${runsDone} of ${runsTotal} runs done`}
                </span>
              </div>
            ) : null}
            {evaluation.partial ? (
              <p
                className='rounded-md border border-gray-4 bg-gray-2 p-2 text-12 text-gray-11'
                data-testid='eval-partial'
              >
                {t`Only some test cases ran, so this run does not count for publishing. Run all cases before you publish.`}
              </p>
            ) : null}
            {evaluation.outOfDate ? (
              <p
                className='rounded-md border border-orange-4 bg-orange-2 p-2 text-12 text-orange-12'
                data-testid='eval-out-of-date'
              >
                {t`The agent changed after this evaluation ran, so it no longer counts for publishing. Run it again.`}
              </p>
            ) : null}
            {evaluation.admin?.capReached ? (
              <p className='text-12 text-orange-11'>
                {t`The evaluation reached the token cap (administrators only).`}
              </p>
            ) : null}
          </div>
        ) : (
          <p className='text-13 text-gray-10' data-testid='eval-never-run'>
            {t`No evaluation has run yet.`}
          </p>
        )}

        {canEdit && evaluation && evaluation.cases.length ? (
          <EvalResults evaluation={evaluation} slug={slug} />
        ) : null}
      </section>

      {/* Gate: the meters against the pass rules (from publish-readiness). */}
      <section aria-label={t`Pass rules`} className='space-y-2'>
        {readiness.isLoading ? (
          <Skeleton className='h-24' />
        ) : readiness.isError || !readiness.data ? (
          <div className='flex items-center gap-2 text-13 text-gray-11'>
            <span>{t`Could not load the pass rules.`}</span>
            <Button
              color='gray'
              label={t`Try again`}
              size='xs'
              variant='outline'
              onClick={() => void readiness.refetch()}
            />
          </div>
        ) : (
          <>
            <div className='flex items-center gap-2'>
              <Icon
                className={cn(
                  'size-4 shrink-0',
                  readiness.data.state === 'blocked'
                    ? 'text-red-11'
                    : 'text-green-11',
                )}
                name={
                  readiness.data.state === 'blocked'
                    ? 'lucide:circle-alert'
                    : 'lucide:circle-check'
                }
              />
              <p
                data-state={readiness.data.state}
                data-testid='eval-gate'
                className={cn(
                  'text-14 font-semibold',
                  readiness.data.state === 'blocked'
                    ? 'text-red-11'
                    : 'text-green-11',
                )}
              >
                {readiness.data.headline}
              </p>
            </div>
            <EvalMeters readiness={readiness.data} />
            <p className='text-12 text-gray-10'>
              {t`The pass rules are set by an administrator in the Agent Builder settings.`}
            </p>
          </>
        )}
      </section>
    </div>
  )
}
