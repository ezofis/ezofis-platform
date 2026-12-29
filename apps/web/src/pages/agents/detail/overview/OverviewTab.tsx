import { useLingui } from '@lingui/react/macro'
import Icon from '@/components/base/icon/Icon'
import Skeleton from '@/components/base/Skeleton'
import cn from '@/utils/cn'
import { formatDatetime } from '@/utils/dayjs'
import { formatReviewRate } from '../../list/agentListModel'
import { useAgentDetail } from '../AgentDetailContext'
import useAgentPublish from '../useAgentPublish'
import AgentModel from './AgentModel'
import AgentType from './AgentType'
import FollowUpLimit from './FollowUpLimit'
import ManageAgent from './ManageAgent'
import ReadingLimit from './ReadingLimit'
import { overviewHeading, overviewSection, overviewText } from './sectionStyle'
import SeeHowItWorks from './SeeHowItWorks'
import StarterUpdate from './StarterUpdate'
import WorkflowCopies from './WorkflowCopies'

// Hidden until customers' own models can be picked: the list only has ours.
const SHOW_MODEL_PICKER = false

/** First tab: what the agent is and where it stands, next to the "See how it works" panel. */
export default function OverviewTab() {
  const { t } = useLingui()
  const { agent, can, goToTab, session, slug } = useAgentDetail()
  const readiness = useAgentPublish(slug).readiness
  const ready = readiness.data
  const draft = session.editor.server
  const hasPublished = draft
    ? draft.liveVersion != null
    : agent?.status === 'live' || agent?.status === 'live_changes_waiting'
  const usedBy = draft?.usedBy
  const rate = formatReviewRate(agent?.reviewRate)
  const skills = draft?.skills.length ?? 0
  const rules = draft?.rules.length ?? 0
  const tables = draft?.tables.length ?? 0
  const documents = draft?.knowledge.length ?? 0
  const nothingYet = skills + rules + tables + documents === 0
  const lastRun = agent?.lastRunAt
    ? formatDatetime(agent.lastRunAt, 'datetime')
    : ''

  return (
    <div className='grid items-start gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]'>
      <div
        className='overflow-hidden rounded-xl border border-gray-3 bg-surface'
        data-testid='agent-overview-card'
      >
        {agent?.purpose ? (
          <section className={overviewSection}>
            <h3 className={overviewHeading}>{t`What it does`}</h3>
            <p className={overviewText}>{agent.purpose}</p>
          </section>
        ) : null}

        {readiness.isLoading ? (
          <section className={overviewSection}>
            <Skeleton className='h-12' />
          </section>
        ) : ready ? (
          <section
            className={overviewSection}
            data-state={ready.state}
            data-testid='agent-overview-ready'
          >
            <h3 className={overviewHeading}>{t`Is it ready to publish?`}</h3>
            {ready.state === 'blocked' ? (
              <>
                <p className={overviewText}>
                  <span className='font-semibold text-orange-11'>{t`Not yet.`}</span>{' '}
                  {ready.reasons.length > 0
                    ? t`In the last evaluation:`
                    : ready.headline}
                </p>
                {ready.reasons.length > 0 ? (
                  <ul className='space-y-1'>
                    {ready.reasons.map((r) => (
                      <li
                        className='flex items-start gap-2 text-12 text-gray-11'
                        key={`${r.code}-${r.text}`}
                      >
                        <Icon
                          className='mt-0.5 size-3.5 shrink-0 text-red-11'
                          name='lucide:x'
                        />
                        <span>{r.text}</span>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </>
            ) : (
              <p className='flex items-center gap-1.5 text-12 text-green-11'>
                <Icon
                  className='size-3.5 shrink-0'
                  name='lucide:circle-check'
                />
                {ready.headline}
              </p>
            )}
          </section>
        ) : null}

        {draft ? (
          <section
            className={overviewSection}
            data-testid='agent-overview-uses'
          >
            <h3 className={overviewHeading}>{t`What it decides by`}</h3>
            <p className={overviewText}>
              {nothingYet
                ? t`There are no rules, skills, tables or documents yet, so its answers can change between runs.`
                : [
                    skills === 1 ? t`1 skill` : t`${skills} skills`,
                    rules === 1 ? t`1 rule` : t`${rules} rules`,
                    tables === 1 ? t`1 table` : t`${tables} tables`,
                    documents === 1 ? t`1 document` : t`${documents} documents`,
                  ].join(' · ')}
            </p>
          </section>
        ) : null}

        <section className={cn(overviewSection, 'grid gap-4 sm:grid-cols-2')}>
          <div
            className='min-w-0 space-y-1.5'
            data-testid='agent-overview-used-by'
          >
            <h3 className={overviewHeading}>{t`Where it is used`}</h3>
            {!draft ? (
              <p
                className={overviewText}
              >{t`Shown to people who can edit this agent.`}</p>
            ) : usedBy == null ? (
              <p
                className={overviewText}
              >{t`Could not check which workflows use this agent.`}</p>
            ) : usedBy.count === 0 ? (
              <p
                className={overviewText}
              >{t`No workflow uses this agent yet.`}</p>
            ) : (
              <ul className='space-y-0.5 text-12 text-gray-11'>
                {usedBy.items.map((i, n) => (
                  <li key={`${i.workflowName}-${i.nodeName}-${n}`}>
                    {i.workflowName}
                    {i.nodeName ? ` · ${i.nodeName}` : ''}
                    {i.pinned ? ` (${t`kept on an older version`})` : ''}
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className='min-w-0 space-y-1.5'>
            <h3 className={overviewHeading}>{t`Recent use`}</h3>
            <ul className='space-y-0.5 text-12 text-gray-10'>
              <li>
                {agent?.lastRunAt
                  ? t`Last run: ${lastRun}`
                  : t`It has not run in a workflow yet.`}
              </li>
              {rate ? (
                <li>{t`A person stepped in on ${rate} of runs (last 30 days).`}</li>
              ) : null}
            </ul>
          </div>
        </section>

        <WorkflowCopies slug={slug} />

        {can('edit') ? <StarterUpdate /> : null}

        {can('edit') ? <AgentType /> : null}
        {can('edit') ? <FollowUpLimit /> : null}
        {can('edit') ? <ReadingLimit /> : null}
        {SHOW_MODEL_PICKER ? <AgentModel /> : null}

        <ManageAgent
          can={can}
          canDeleteForGood={!hasPublished && !agent?.lastRunAt}
          name={agent?.name ?? ''}
          purpose={agent?.purpose ?? ''}
          slug={slug}
        />
      </div>

      <SeeHowItWorks
        canRun={can('create')}
        hasPublished={hasPublished}
        slug={slug}
        onOpenTryIt={() => goToTab('try')}
      />
    </div>
  )
}
