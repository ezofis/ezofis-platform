import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { agentUseApi, agentUseKeys, type WhereUsedRow } from '@/api/v6/agentUse'
import Badge from '@/components/base/Badge'
import Button from '@/components/base/button/Button'
import Skeleton from '@/components/base/Skeleton'
import { groupByWorkflow } from './useItModel'

/**
 * "Where it is used" (`GET use/where-used`): every agent step that runs this
 * agent or a workflow's own copy of it, grouped by workflow, with a link to
 * the workflow editor and where changes to the agent apply for that step.
 */
export default function WhereUsedList({ slug }: { slug: string }) {
  const { t } = useLingui()
  const used = useQuery({
    queryKey: agentUseKeys.whereUsed(slug),
    retry: false,
    queryFn: () => agentUseApi.whereUsed(slug),
  })

  const scopeText = (row: WhereUsedRow) =>
    row.scope === 'own_copy'
      ? t`This workflow only: it has its own copy, so changes here do not reach it.`
      : t`All workflows: changes you publish here reach this step.`
  const versionText = (row: WhereUsedRow) => {
    const version = row.pinnedVersion
    return row.versionPolicy === 'pinned' && version != null
      ? t`Runs version ${version}`
      : t`Runs the published version`
  }

  return (
    <section
      aria-label={t`Where it is used`}
      className='space-y-2'
      data-testid='use-where-used'
    >
      <h3 className='text-14 font-semibold text-gray-12'>{t`Where it is used`}</h3>
      {used.isLoading ? (
        <Skeleton className='h-16' />
      ) : used.isError || !used.data ? (
        <div className='flex items-center gap-2 text-13 text-gray-11'>
          <span>{t`Could not load where this agent is used.`}</span>
          <Button
            color='gray'
            label={t`Try again`}
            size='xs'
            variant='outline'
            onClick={() => void used.refetch()}
          />
        </div>
      ) : !used.data.steps.length ? (
        <p className='text-13 text-gray-10' data-testid='use-where-used-empty'>
          {t`No workflow uses this agent yet.`}
        </p>
      ) : (
        <>
          <ul className='divide-y divide-gray-3 rounded-xl border border-gray-4'>
            {groupByWorkflow(used.data.steps).map((group) => (
              <li
                className='space-y-1 p-3'
                data-testid='use-where-used-row'
                key={group.workflowId}
              >
                <div className='flex flex-wrap items-center gap-2'>
                  <Link
                    className='text-13 font-medium text-primary-11 hover:underline'
                    params={{ workflowId: group.workflowId }}
                    to='/workflow-builder/$workflowId'
                  >
                    {group.rows[0].workflowName}
                  </Link>
                  <Badge
                    color={group.rows[0].workflowLive ? 'green' : 'gray'}
                    label={group.rows[0].workflowLive ? t`Published` : t`Draft`}
                  />
                </div>
                {group.rows.map((row, i) => {
                  const stepNumber = i + 1
                  return (
                    <p className='text-12 text-gray-11' key={row.stepId}>
                      <span className='font-medium text-gray-12'>
                        {row.stepName}
                        {/* Two steps with the same name in one workflow: number them so the lines differ. */}
                        {group.rows.filter((r) => r.stepName === row.stepName)
                          .length > 1
                          ? ` (${t`step ${stepNumber}`})`
                          : ''}
                      </span>
                      {' · '}
                      {versionText(row)}
                      {' · '}
                      <span data-scope={row.scope}>{scopeText(row)}</span>
                    </p>
                  )
                })}
              </li>
            ))}
          </ul>
          {used.data.truncated ? (
            <p className='text-12 text-gray-10'>
              {t`Only the first rows are shown.`}
            </p>
          ) : null}
        </>
      )}
    </section>
  )
}
