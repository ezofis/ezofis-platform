import { useLingui } from '@lingui/react/macro'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import {
  type CSSProperties,
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import {
  getAgentOne,
  getAgentsOverview,
  restoreAgent,
} from '@/api/v6/agentLifecycle'
import { readinessKey } from '@/api/v6/agentReadiness'
import Badge from '@/components/base/Badge'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import EmptyState from '@/components/base/EmptyState'
import Skeleton from '@/components/base/Skeleton'
import Tab from '@/components/base/tabs/Tab'
import Tabs from '@/components/base/tabs/Tabs'
import useSettingsTopbar from '@/pages/settings/hooks/useSettingsTopbar'
import {
  SectionsBare,
  SectionsOpenByDefault,
} from '@/pages/workflows/components/settings/common/SettingsSection'
import { agentBuilderKeys } from '@/pages/workflows/hooks/useAgentBuilder'
import { agentDraftKey } from '@/pages/workflows/hooks/useAgentDraftEditor'
import cn from '@/utils/cn'
import { statusColor } from '../list/agentListModel'
import TryItTab from '../try/TryItTab'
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

/** The tabs where you change the agent: a Try it panel sits beside them on wide screens. */
const DOCK_TABS = new Set([
  'instructions',
  'skills',
  'tables',
  'checks',
  'tools',
])
const DOCK_KEY = 'agent-try-dock'

/**
 * Agent detail (`/agents/$slug/$tab`, design 3.3): header, publish-gate bar,
 * the shared draft with autosave, and the tabs. The editors inside the tabs
 * are the same components the workflow Agent step uses.
 */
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
  const listed = list.data?.find((a) => a.slug === slug) ?? null
  // The list hides a workflow's own copy ("Keep in this workflow only"): ask for this one agent so the copy still opens.
  const one = useQuery({
    enabled: visible && list.isSuccess && !listed,
    queryKey: ['agent-one', slug],
    retry: false,
    queryFn: () => getAgentOne(slug),
  })
  const agent = listed ?? one.data ?? null
  const workflowCopy = !listed && Boolean(one.data)

  // "Agents > <name>" in the top bar.
  // Never the internal id: while the name loads the crumb shows a short placeholder.
  const crumbName = agent?.name || t`Loading…`
  const breadcrumbs = useMemo(
    () => ({
      items: [{ key: 'agents', label: t`Agents` }, { label: crumbName }],
      onNavigate: () => void navigate({ to: '/agents' }),
    }),
    [crumbName, navigate, t],
  )
  useSettingsTopbar(breadcrumbs)
  // Agents released by EZOFIS (releases-api.md) open like any other agent: every tab shows their content.
  const canChange = canEdit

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
  const [dockOpen, setDockOpen] = useState(
    () => localStorage.getItem(DOCK_KEY) !== 'closed',
  )
  // With the side panel open, the tab and the panel share one fixed-height row that fits the screen: the tab scrolls inside it, the panel stays put.
  const dockRef = useRef<HTMLDivElement | null>(null)
  const [dockHeight, setDockHeight] = useState<number>()
  const toggleDock = useCallback(() => {
    setDockOpen((open) => {
      localStorage.setItem(DOCK_KEY, open ? 'closed' : 'open')
      return !open
    })
  }, [])
  const wantsDock =
    dockOpen &&
    Boolean(
      active &&
      DOCK_TABS.has(active.id) &&
      (active.needs !== 'edit' || canEdit),
    )
  useEffect(() => {
    if (!wantsDock) return
    const fit = () => {
      const el = dockRef.current
      if (!el) return
      // Fit inside the page's own scroll area (not the window), so the page never scrolls as well.
      let scroller: HTMLElement | null = el.parentElement
      while (
        scroller &&
        !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)
      ) {
        scroller = scroller.parentElement
      }
      const rect = el.getBoundingClientRect()
      if (!scroller) {
        setDockHeight(
          Math.max(340, Math.round(window.innerHeight - rect.top - 16)),
        )
        return
      }
      const box = scroller.getBoundingClientRect()
      const offset = rect.top - box.top + scroller.scrollTop
      // Space the page keeps under the row (padding/margins of everything up to the scroll area).
      let padBottom = 0
      for (let n: HTMLElement | null = el; n; n = n.parentElement) {
        const cs = getComputedStyle(n)
        padBottom +=
          (n === el ? 0 : parseFloat(cs.paddingBottom) || 0) +
          (parseFloat(cs.marginBottom) || 0)
        if (n === scroller) break
      }
      setDockHeight(
        Math.max(340, Math.floor(scroller.clientHeight - padBottom - offset)),
      )
    }
    fit()
    window.addEventListener('resize', fit)
    // Banners above the tabs load later and push the panel down; re-fit when they do.
    const timer = window.setInterval(fit, 400)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('resize', fit)
    }
  }, [wantsDock])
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

  if (moduleLoading || (list.isSuccess && !listed && one.isLoading))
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

  if (list.isSuccess && !agent && (one.isSuccess || one.isError))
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
  const agentType = editor.server?.agentType
  const TabBody = active?.Component
  const needsEdit = active?.needs === 'edit' && !canEdit
  const dockable = Boolean(active && DOCK_TABS.has(active.id) && !needsEdit)
  const docked = dockable && dockOpen

  return (
    <AgentDetailContext.Provider value={context}>
      <div data-testid='agent-detail'>
        {/* Same build as the other builder headers (New Workflow, New agent): back, title, actions on the right. */}
        <header className='flex items-center justify-between gap-3 border-b border-gray-4 bg-surface-primary px-6 py-3 shadow-xs'>
          <div className='flex min-w-0 flex-1 items-center gap-3'>
            <IconButton
              ariaLabel={t`Back to agents`}
              className='shrink-0'
              color='gray'
              icon='lucide:arrow-left'
              size='sm'
              title={t`Back to agents`}
              variant='ghost'
              onClick={() => void navigate({ to: '/agents' })}
            />
            <div className='min-w-0 flex-1 space-y-0.5'>
              <div className='flex min-w-0 items-center gap-2'>
                <h2 className='truncate text-sm font-semibold text-gray-12'>
                  {agent?.name || crumbName}
                </h2>
                {agent ? (
                  <Badge
                    color={statusColor(agent.status)}
                    label={statusLabels[agent.status]}
                  />
                ) : null}
                {workflowCopy ? (
                  <span
                    data-testid='agent-workflow-copy'
                    title={t`A workflow's own copy of a shared agent. It is not in the Agents list; changes here apply only to that workflow.`}
                  >
                    <Badge color='blue' label={t`Workflow copy`} />
                  </span>
                ) : null}
                {agentType ? (
                  <Badge
                    color='gray'
                    label={
                      agentType === 'chat' ? t`Chat agent` : t`Workflow agent`
                    }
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
                {!canEdit ? <Badge color='gray' label={t`View only`} /> : null}
              </div>
              {agent?.purpose ? (
                <p
                  className='line-clamp-2 max-w-4xl text-12 leading-4 text-gray-10'
                  title={agent.purpose}
                >
                  {agent.purpose}
                </p>
              ) : null}
            </div>
          </div>
          <div className='flex shrink-0 items-center gap-3'>
            {/* Beside the actions, not a line of its own: an empty line pushed the title off centre. */}
            <div className='max-w-80 min-w-0 truncate'>
              <DraftSaveState session={session} quietWhenSaved />
            </div>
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

          <div className='flex items-center gap-3'>
            <div className='min-w-0 flex-1'>
              <Tabs
                listClassName='flex-nowrap overflow-x-auto'
                tabClassName='h-9'
                value={active?.id ?? DEFAULT_AGENT_TAB}
                onChange={(v) => v && goToTab(v)}
              >
                {AGENT_TABS.map((def) => (
                  <Fragment key={def.id}>
                    {def.id === 'evaluation' ? (
                      <span
                        className='h-5 w-px shrink-0 self-center bg-gray-4'
                        aria-hidden
                      />
                    ) : null}
                    <Tab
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
                  </Fragment>
                ))}
              </Tabs>
            </div>
            {dockable ? (
              <Button
                className='hidden shrink-0 xl:inline-flex'
                color='gray'
                data-testid='try-dock-toggle'
                label={dockOpen ? t`Hide Try it` : t`Show Try it`}
                size='xs'
                variant='outline'
                icon={
                  dockOpen
                    ? 'lucide:panel-right-close'
                    : 'lucide:panel-right-open'
                }
                onClick={toggleDock}
              />
            ) : null}
          </div>

          <div
            ref={dockRef}
            className={cn(
              docked &&
                'xl:grid xl:h-[var(--dock-h)] xl:grid-cols-[minmax(0,1fr)_26rem] xl:items-stretch xl:gap-4',
            )}
            style={
              docked && dockHeight
                ? ({ '--dock-h': `${dockHeight}px` } as CSSProperties)
                : undefined
            }
          >
            <div
              data-testid={`agent-tab-${active?.id ?? DEFAULT_AGENT_TAB}`}
              className={cn(
                'min-w-0',
                docked &&
                  'ez-scrollbar xl:h-full xl:min-h-0 xl:overflow-y-auto xl:pr-1',
              )}
            >
              {needsEdit ? (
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
                    <SectionsBare.Provider value>
                      <TabBody slug={slug} />
                    </SectionsBare.Provider>
                  </SectionsOpenByDefault.Provider>
                </TabErrorBoundary>
              ) : null}
            </div>
            {docked ? (
              <aside
                aria-label={t`Try it`}
                className='mt-3 hidden min-h-0 xl:mt-0 xl:block'
                data-testid='try-dock'
              >
                <TryItTab slug={slug} docked />
              </aside>
            ) : null}
          </div>
        </div>
      </div>
    </AgentDetailContext.Provider>
  )
}
