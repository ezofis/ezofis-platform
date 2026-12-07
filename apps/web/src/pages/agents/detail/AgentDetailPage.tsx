import { useLingui } from '@lingui/react/macro'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { useCallback, useEffect, useMemo, useRef } from 'react'
import { getAgentsOverview, restoreAgent } from '@/api/v6/agentLifecycle'
import { readinessKey } from '@/api/v6/agentReadiness'
import Badge from '@/components/base/Badge'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import EmptyState from '@/components/base/EmptyState'
import Skeleton from '@/components/base/Skeleton'
import Tab from '@/components/base/tabs/Tab'
import Tabs from '@/components/base/tabs/Tabs'
import Title from '@/components/base/Title'
import useSettingsTopbar from '@/pages/settings/hooks/useSettingsTopbar'
import {
  SectionsFlat,
  SectionsOpenByDefault,
} from '@/pages/workflows/components/settings/common/SettingsSection'
import { agentBuilderKeys } from '@/pages/workflows/hooks/useAgentBuilder'
import { agentDraftKey } from '@/pages/workflows/hooks/useAgentDraftEditor'
import cn from '@/utils/cn'
import { statusColor } from '../list/agentListModel'
import useAgentsModule from '../useAgentsModule'
import {
  AgentDetailContext,
  type AgentDetailContextValue,
} from './AgentDetailContext'
import { DraftBanners, DraftSaveState } from './DraftStatus'
import GateBar from './GateBar'
import TabErrorBoundary from './TabErrorBoundary'
import { AGENT_TABS, DEFAULT_AGENT_TAB, findAgentTab } from './tabs'
import useAgentDraftSession from './useAgentDraftSession'
import useAgentPublish from './useAgentPublish'

interface Props {
  slug: string
  tab: string
}

/**
 * Agent detail (`/agents/$slug/$tab`, design 3.3): header, publish-gate bar,
 * the shared draft with autosave, and the tabs. The editors inside the tabs
 * are the same components the workflow Agent step uses.
 */
/** First sentence of the purpose, cut to a header-sized line; the full text stays in the tooltip. */
const shortPurpose = (text: string, max = 110) => {
  const first = text.trim().split(/(?<=[.!?])\s/)[0] ?? text
  return first.length > max ? `${first.slice(0, max).trimEnd()}…` : first
}

export default function AgentDetailPage({ slug, tab }: Props) {
  const { i18n, t } = useLingui()
  const navigate = useNavigate()
  const client = useQueryClient()
  const { can, isLoading: moduleLoading, visible } = useAgentsModule()
  const canEdit = can('edit')

  const list = useQuery({
    enabled: visible,
    queryFn: getAgentsOverview,
    queryKey: ['agents-overview'],
    retry: false,
  })
  const agent = list.data?.find((a) => a.slug === slug) ?? null

  // "Agents > <name>" in the top bar.
  const crumbName = agent?.name || slug
  const breadcrumbs = useMemo(
    () => ({
      items: [{ key: 'agents', label: t`Agents` }, { label: crumbName }],
      onNavigate: () => void navigate({ to: '/agents' }),
    }),
    [crumbName, navigate, t],
  )
  useSettingsTopbar(breadcrumbs)
  // Released by EZOFIS (releases-api.md): the client uses it but cannot read or change its text; its draft is never loaded.
  const managed = agent?.managed === true
  const canChange = canEdit && !managed

  const refreshReadiness = useCallback(
    () => client.invalidateQueries({ queryKey: readinessKey(slug) }),
    [client, slug],
  )
  const session = useAgentDraftSession(slug, {
    enabled: visible && canChange && list.isSuccess,
    onSaved: () => {
      void refreshReadiness()
      void client.invalidateQueries({ queryKey: ['agents-overview'] })
    },
  })
  const { editor } = session
  const etag = editor.server?.etag
  const afterPublish = useCallback(() => {
    void client.invalidateQueries({ queryKey: ['agents-overview'] })
    void client.invalidateQueries({ queryKey: agentDraftKey(slug) })
    void client.invalidateQueries({ queryKey: agentBuilderKeys.versions(slug) })
  }, [client, slug])
  const gate = useAgentPublish(slug, afterPublish)

  const active = findAgentTab(tab)
  const goToTab = useCallback(
    (next: string) =>
      void navigate({
        params: { slug, tab: next },
        to: '/agents/$slug/$tab',
      }),
    [navigate, slug],
  )

  // An unknown tab in the address goes to the overview.
  useEffect(() => {
    if (!active)
      void navigate({
        params: { slug, tab: DEFAULT_AGENT_TAB },
        replace: true,
        to: '/agents/$slug/$tab',
      })
  }, [active, navigate, slug])

  // Any change to the draft or a visit to another tab may change readiness.
  const seen = useRef({ etag, tab })
  useEffect(() => {
    if (seen.current.etag === etag && seen.current.tab === tab) return
    seen.current = { etag, tab }
    void refreshReadiness()
  }, [etag, refreshReadiness, tab])

  const context = useMemo<AgentDetailContextValue>(
    () => ({ agent, can, goToTab, session, slug }),
    [agent, can, goToTab, session, slug],
  )

  const statusLabels = {
    archived: t`Archived`,
    draft: t`Draft`,
    live: t`Live`,
    live_changes_waiting: t`Unpublished changes`,
  }

  const back = (
    <Link className='text-13 text-primary-11 hover:underline' to='/agents'>
      ← {t`Back to agents`}
    </Link>
  )

  if (moduleLoading)
    return (
      <div aria-busy='true' className='space-y-3 p-6'>
        <Skeleton className='h-8 w-64' />
        <Skeleton className='h-12' />
        <Skeleton className='h-64' />
      </div>
    )

  if (!visible)
    return (
      <div className='flex justify-center p-10'>
        <EmptyState
          description={t`Ask your account administrator or EZOFIS support to turn it on.`}
          icon='lucide:bot'
          title={t`Agents are not enabled for your account`}
        />
      </div>
    )

  if (list.isSuccess && !agent)
    return (
      <div className='space-y-4 p-6'>
        {back}
        <EmptyState
          description={t`It may have been deleted, or the link is wrong.`}
          icon='lucide:search-x'
          title={t`This agent could not be found`}
        />
      </div>
    )

  if (agent?.status === 'archived')
    return (
      <div className='space-y-4 p-6'>
        {back}
        <EmptyState
          description={t`It refuses new runs. Restore it to edit or use it again.`}
          icon='lucide:archive'
          title={t`This agent was archived`}
        />
        {can('delete') ? (
          <div className='flex justify-center'>
            <Button
              icon='lucide:archive-restore'
              label={t`Restore`}
              onClick={() =>
                void restoreAgent(slug).then(() =>
                  client.invalidateQueries({ queryKey: ['agents-overview'] }),
                )
              }
            />
          </div>
        ) : null}
      </div>
    )

  const version = editor.server?.headVersion || agent?.latestVersion || null
  const readiness = gate.readiness.data
  const publishVersionId = readiness?.version?.id
  const publishVersion = readiness?.version?.number || version
  const publishVisible =
    canChange && readiness !== undefined && readiness.state !== 'published'
  const publishReady =
    readiness?.state === 'passing' &&
    readiness.canPublish &&
    Boolean(publishVersionId)
  // Tabs that hold something to fix before this agent can go live.
  const needsFix = new Set<string>()
  if (readiness?.state === 'blocked' && readiness.gateEnabled)
    needsFix.add('evaluation')
  if (
    editor.problems.length > 0 ||
    (editor.save.kind === 'saved' && editor.save.result.needs === 'fixes')
  )
    needsFix.add('instructions')
  const TabBody = active?.Component
  const needsEdit = active?.needs === 'edit' && !canEdit
  const lockedByEzofis =
    managed && (active?.needs === 'edit' || active?.id === 'evaluation')

  return (
    <AgentDetailContext.Provider value={context}>
      <div data-testid='agent-detail'>
        <header className='flex flex-wrap items-center justify-between gap-3 border-b border-gray-3 bg-surface px-4 py-2.5 shadow-xs'>
          <div className='flex min-w-0 flex-1 items-center gap-3'>
            <IconButton
              ariaLabel={t`Back to agents`}
              color='gray'
              icon='lucide:arrow-left'
              size='sm'
              title={t`Back to agents`}
              variant='ghost'
              onClick={() => void navigate({ to: '/agents' })}
            />
            <div className='min-w-0 space-y-1'>
              <div className='flex flex-wrap items-center gap-2'>
                <Title level={3} title={agent?.name || slug} />
                {agent ? (
                  <Badge
                    color={statusColor(agent.status)}
                    label={statusLabels[agent.status]}
                  />
                ) : null}
                {version ? (
                  <Badge
                    color='gray'
                    label={
                      editor.server?.pendingDraft && agent?.status !== 'draft'
                        ? t`v${version} draft`
                        : t`v${version}`
                    }
                  />
                ) : null}
                {managed ? (
                  <Badge color='blue' label={t`Managed by EZOFIS`} />
                ) : !canEdit ? (
                  <Badge color='gray' label={t`View only`} />
                ) : null}
              </div>
              {agent?.purpose ? (
                <p
                  className='max-w-3xl truncate text-12 leading-4 text-gray-10'
                  title={agent.purpose}
                >
                  {shortPurpose(agent.purpose)}
                </p>
              ) : null}
              <DraftSaveState session={session} quietWhenSaved />
            </div>
          </div>
          <div className='flex shrink-0 items-center gap-2'>
            {publishVisible ? (
              <Button
                disabled={!publishReady}
                label={t`Publish v${publishVersion}`}
                loading={gate.publish.isPending}
                size='sm'
                onClick={() =>
                  publishVersionId && gate.publish.mutate(publishVersionId)
                }
              />
            ) : null}
          </div>
        </header>

        <div className='space-y-3 px-4 pt-3 pb-6'>
          <GateBar
            canPublish={canChange}
            showPublish={false}
            slug={slug}
            onGoToTab={goToTab}
            onPublished={afterPublish}
          />
          {gate.publish.isError ? (
            <p className='text-12 text-red-11' role='alert'>
              {t`It was not published. Nothing went live. See the reasons above, or try again.`}
            </p>
          ) : null}

          {editor.isError ? (
            <div
              className='flex flex-wrap items-center justify-between gap-2 rounded-xl border border-red-4 bg-red-2 p-3 text-12 text-red-11'
              role='alert'
            >
              <span>{t`Could not load this agent's instructions, skills and rules. They are not empty, they just could not be read.`}</span>
              <Button
                color='red'
                label={t`Try again`}
                size='sm'
                variant='outline'
                onClick={editor.retry}
              />
            </div>
          ) : null}
          <DraftBanners session={session} />

          <Tabs
            listClassName='flex-nowrap overflow-x-auto'
            tabClassName='h-9'
            value={active?.id ?? DEFAULT_AGENT_TAB}
            onChange={(v) => v && goToTab(v)}
          >
            {AGENT_TABS.map((def) => (
              <Tab
                key={def.id}
                value={def.id}
                label={
                  <span
                    className={cn(
                      'inline-flex items-center gap-1.5',
                      needsFix.has(def.id) && 'text-orange-11',
                    )}
                  >
                    {i18n._(def.label)}
                    {needsFix.has(def.id) ? (
                      <span className='rounded bg-orange-3 px-1.5 text-11 leading-4 font-medium text-orange-11'>
                        {t`Fix`}
                      </span>
                    ) : null}
                  </span>
                }
              />
            ))}
          </Tabs>

          <div data-testid={`agent-tab-${active?.id ?? DEFAULT_AGENT_TAB}`}>
            {lockedByEzofis ? (
              <EmptyState
                description={t`EZOFIS provides and updates this agent, so its instructions, skills and checks are not shown here. Change how it works for a workflow in that workflow's agent step: master forms, a note for the step, and check severity.`}
                icon='lucide:shield-check'
                title={t`Managed by EZOFIS`}
              />
            ) : needsEdit ? (
              <EmptyState
                description={t`You can see the results, not the text. Ask for edit rights to change this agent.`}
                icon='lucide:eye'
                title={t`View only`}
              />
            ) : TabBody ? (
              <TabErrorBoundary
                key={active.id}
                fallback={
                  <p className='p-4 text-13 text-red-11' role='alert'>
                    {t`This tab could not be shown. The rest of the page still works. Reload the page to try again.`}
                  </p>
                }
              >
                <SectionsOpenByDefault.Provider value>
                  <SectionsFlat.Provider value>
                    <TabBody slug={slug} />
                  </SectionsFlat.Provider>
                </SectionsOpenByDefault.Provider>
              </TabErrorBoundary>
            ) : null}
          </div>
        </div>
      </div>
    </AgentDetailContext.Provider>
  )
}
