import { useLingui } from '@lingui/react/macro'
import { formatDatetime } from '@/utils/dayjs'
import { formatReviewRate } from '../../list/agentListModel'
import { useAgentDetail } from '../AgentDetailContext'
import FollowUpLimit from './FollowUpLimit'
import ManageAgent from './ManageAgent'
import ReadingLimit from './ReadingLimit'
import SeeHowItWorks from './SeeHowItWorks'
import StarterUpdate from './StarterUpdate'

/** First tab: the "See how it works" panel, then what the agent uses and where it is used. */
export default function OverviewTab() {
  const { t } = useLingui()
  const { agent, can, goToTab, session, slug } = useAgentDetail()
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
  const lastRun = agent?.lastRunAt
    ? formatDatetime(agent.lastRunAt, 'datetime')
    : ''

  return (
    <div className='grid gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]'>
      <SeeHowItWorks
        canRun={can('create')}
        hasPublished={hasPublished}
        slug={slug}
        onOpenTryIt={() => goToTab('try')}
      />

      <div className='space-y-4'>
        {agent?.purpose ? (
          <section className='space-y-1'>
            <h3 className='text-12 font-semibold text-gray-11'>{t`What it does`}</h3>
            <p className='text-13 text-gray-12'>{agent.purpose}</p>
          </section>
        ) : null}

        {draft ? (
          <section className='space-y-1' data-testid='agent-overview-uses'>
            <h3 className='text-12 font-semibold text-gray-11'>{t`What it decides by`}</h3>
            <ul className='space-y-0.5 text-13 text-gray-12'>
              <li>
                {skills === 1 ? t`1 skill` : t`${skills} skills`},{' '}
                {rules === 1 ? t`1 rule` : t`${rules} rules`}
              </li>
              <li>
                {tables === 1 ? t`1 table` : t`${tables} tables`},{' '}
                {documents === 1 ? t`1 document` : t`${documents} documents`}
              </li>
            </ul>
          </section>
        ) : null}

        <section className='space-y-1' data-testid='agent-overview-used-by'>
          <h3 className='text-12 font-semibold text-gray-11'>{t`Where it is used`}</h3>
          {!draft ? (
            <p className='text-13 text-gray-10'>{t`Shown to people who can edit this agent.`}</p>
          ) : usedBy == null ? (
            <p className='text-13 text-gray-10'>{t`Could not check which workflows use this agent.`}</p>
          ) : usedBy.count === 0 ? (
            <p className='text-13 text-gray-10'>{t`No workflow uses this agent yet.`}</p>
          ) : (
            <ul className='space-y-0.5 text-13 text-gray-12'>
              {usedBy.items.map((i, n) => (
                <li key={`${i.workflowName}-${i.nodeName}-${n}`}>
                  {i.workflowName}
                  {i.nodeName ? ` · ${i.nodeName}` : ''}
                  {i.pinned ? ` (${t`kept on an older version`})` : ''}
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className='space-y-1'>
          <h3 className='text-12 font-semibold text-gray-11'>{t`Recent use`}</h3>
          <ul className='space-y-0.5 text-13 text-gray-12'>
            <li>
              {agent?.lastRunAt
                ? t`Last run: ${lastRun}`
                : t`It has not run in a workflow yet.`}
            </li>
            {rate ? (
              <li>{t`A person stepped in on ${rate} of runs (last 30 days).`}</li>
            ) : null}
          </ul>
        </section>

        {can('edit') ? <StarterUpdate /> : null}

        {can('edit') ? <FollowUpLimit /> : null}
        {can('edit') ? <ReadingLimit /> : null}

        <ManageAgent
          can={can}
          canDeleteForGood={!hasPublished && !agent?.lastRunAt}
          name={agent?.name ?? ''}
          purpose={agent?.purpose ?? ''}
          slug={slug}
        />
      </div>
    </div>
  )
}
