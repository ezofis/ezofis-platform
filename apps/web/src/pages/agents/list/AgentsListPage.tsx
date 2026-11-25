import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useEffect, useRef, useState } from 'react'
import { getAgentsOverview } from '@/api/v6/agentLifecycle'
import Alert from '@/components/base/Alert'
import Badge from '@/components/base/Badge'
import Button from '@/components/base/button/Button'
import EmptyState from '@/components/base/EmptyState'
import InputText from '@/components/base/inputs/InputText'
import Skeleton from '@/components/base/Skeleton'
import Title from '@/components/base/Title'
import { formatDatetime } from '@/utils/dayjs'
import { isGuideDismissed, rememberGuideDismissed } from '../guide/guideModel'
import useAgentGuide from '../guide/useAgentGuide'
import useGuideDismissKey from '../guide/useGuideDismissKey'
import useAgentsModule from '../useAgentsModule'
import {
  type AgentListFilter,
  filterAgents,
  FILTERS,
  formatReviewRate,
  statusColor,
} from './agentListModel'

const AgentsListPage = () => {
  const { t } = useLingui()
  const navigate = useNavigate()
  const { can, isLoading: moduleLoading, visible } = useAgentsModule()
  const [filter, setFilter] = useState<AgentListFilter>('all')
  const [query, setQuery] = useState('')

  const list = useQuery({
    enabled: visible,
    queryFn: getAgentsOverview,
    queryKey: ['agents-overview'],
    retry: false,
  })
  const guide = useAgentGuide()
  const guideKey = useGuideDismissKey()
  const startGuide = () => {
    rememberGuideDismissed(guideKey, false) // asking for it again undoes "Don't show again"
    guide.start()
  }

  // A first-time person (no agents yet, may create) gets the guide once, unless they said not to show it again.
  const offered = useRef(false)
  const isEmpty = list.data?.length === 0
  const canCreate = can('create')
  useEffect(() => {
    if (offered.current || !isEmpty || !canCreate) return
    offered.current = true
    if (!guide.open && !isGuideDismissed(guideKey)) guide.start()
  }, [canCreate, guide, guideKey, isEmpty])

  const filterLabels: Record<AgentListFilter, string> = {
    all: t`All`,
    archived: t`Archived`,
    attention: t`Needs attention`,
    draft: t`Drafts`,
    live: t`Live`,
  }
  const statusLabels = {
    archived: t`Archived`,
    draft: t`Draft`,
    live: t`Live`,
    live_changes_waiting: t`Live · changes not published`,
  }

  const header = (
    <div className='flex flex-wrap items-start justify-between gap-3'>
      <Title
        description={t`Build, test and publish agents that your workflows can use.`}
        level={1}
        title={t`Agents`}
      />
      {visible &&
        (can('create') ? (
          <div className='flex flex-wrap gap-2'>
            {!guide.open && (
              <Button
                color='gray'
                icon='lucide:map'
                label={t`Guided first agent`}
                variant='outline'
                onClick={startGuide}
              />
            )}
            <Button
              icon='lucide:plus'
              label={t`New agent`}
              onClick={() => navigate({ to: '/agents/new' })}
            />
          </div>
        ) : (
          <Badge color='gray' label={t`View only`} />
        ))}
    </div>
  )

  if (moduleLoading) {
    return (
      <div className='space-y-3 p-6'>
        <Skeleton className='h-8 w-48' />
        <Skeleton className='h-40' />
      </div>
    )
  }

  if (!visible) {
    return (
      <div className='p-6'>
        {header}
        <div className='mt-10 flex justify-center'>
          <EmptyState
            description={t`Ask your account administrator or EZOFIS support to turn it on.`}
            icon='lucide:bot'
            title={t`Agents are not enabled for your account`}
          />
        </div>
      </div>
    )
  }

  const rows = list.data ? filterAgents(list.data, filter, query) : []

  return (
    <div className='space-y-4 p-6'>
      {header}

      {list.isLoading && (
        <div aria-busy='true' className='space-y-2'>
          <Skeleton className='h-10' />
          <Skeleton className='h-10' />
          <Skeleton className='h-10' />
        </div>
      )}

      {list.isError && (
        <div className='space-y-2'>
          <Alert
            text={t`We could not load your agents. Nothing was changed. Check your connection and try again.`}
            variant='red'
          />
          <Button
            color='gray'
            label={t`Try again`}
            size='sm'
            variant='outline'
            onClick={() => list.refetch()}
          />
        </div>
      )}

      {list.data && list.data.length === 0 && (
        <div className='flex justify-center py-10'>
          <EmptyState
            icon='lucide:bot'
            title={t`No agents yet`}
            description={
              can('create')
                ? t`An agent reads a request, follows your instructions and rules, and gives a result your workflow can use. Start from a ready-made template, or let the guide take you through your first agent step by step.`
                : t`An agent reads a request, follows your instructions and rules, and gives a result your workflow can use. Nobody in your account has made one yet. Ask an administrator if you need one.`
            }
            primaryActionLabel={
              can('create') ? t`Start from a template` : undefined
            }
            secondaryActionLabel={
              can('create') && !guide.open
                ? t`Guide me through my first agent`
                : undefined
            }
            onPrimaryAction={() =>
              navigate({
                params: { mode: 'template' },
                to: '/agents/new/$mode',
              })
            }
            onSecondaryAction={startGuide}
          />
        </div>
      )}

      {list.data && list.data.length > 0 && (
        <>
          <div className='flex flex-wrap items-center gap-2'>
            <InputText
              className='w-72'
              placeholder={t`Search agents`}
              value={query}
              onChange={setQuery}
            />
            {FILTERS.map((f) => (
              <Button
                color={filter === f ? 'primary' : 'gray'}
                key={f}
                label={filterLabels[f]}
                size='sm'
                variant={filter === f ? 'subtle' : 'outline'}
                onClick={() => setFilter(f)}
              />
            ))}
          </div>

          <div className='overflow-x-auto rounded border border-gray-4'>
            <table className='w-full text-left text-13'>
              <thead className='bg-gray-2 text-gray-11'>
                <tr>
                  <th className='p-3'>{t`Agent`}</th>
                  <th className='p-3'>{t`Status`}</th>
                  <th className='p-3'>{t`Latest version`}</th>
                  <th className='p-3'>{t`Last run`}</th>
                  <th
                    className='p-3'
                    title={t`Share of runs a person had to look at`}
                  >
                    {t`Review rate`}
                  </th>
                  <th className='p-3'>{t`Owner`}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((a) => {
                  const rate = formatReviewRate(a.reviewRate)
                  return (
                    <tr
                      className='cursor-pointer border-t border-gray-4 hover:bg-gray-2'
                      key={a.slug}
                      onClick={() =>
                        navigate({
                          params: { slug: a.slug, tab: 'overview' },
                          to: '/agents/$slug/$tab',
                        })
                      }
                    >
                      <td className='p-3'>
                        <div className='font-semibold text-gray-13'>
                          {a.name}
                        </div>
                        <div className='text-12 text-gray-11'>{a.purpose}</div>
                      </td>
                      <td className='p-3'>
                        <Badge
                          color={statusColor(a.status)}
                          label={statusLabels[a.status]}
                        />
                      </td>
                      <td className='p-3'>
                        {a.latestVersion ? `v${a.latestVersion}` : '—'}
                      </td>
                      <td className='p-3'>
                        {a.lastRunAt
                          ? formatDatetime(a.lastRunAt)
                          : t`No runs yet`}
                      </td>
                      <td className='p-3'>{rate ?? t`No runs yet`}</td>
                      <td className='p-3'>{a.owner ?? '—'}</td>
                    </tr>
                  )
                })}
                {rows.length === 0 && (
                  <tr>
                    <td className='p-6 text-center text-gray-11' colSpan={6}>
                      {t`No agents match these filters.`}{' '}
                      <button
                        className='text-primary-11 underline'
                        type='button'
                        onClick={() => {
                          setFilter('all')
                          setQuery('')
                        }}
                      >
                        {t`Clear filters`}
                      </button>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <p className='text-12 text-gray-11'>
            {t`Review rate is the share of runs where a person had to step in. Lower is better.`}
          </p>
        </>
      )}
    </div>
  )
}

AgentsListPage.displayName = 'AgentsListPage'
export default AgentsListPage
