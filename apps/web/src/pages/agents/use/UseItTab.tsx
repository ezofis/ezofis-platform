import { useLingui } from '@lingui/react/macro'
import Button from '@/components/base/button/Button'
import type { AgentTabProps } from '../detail/tabs'
import { useAgentDetail } from '../detail/AgentDetailContext'
import AddToWorkflow from './AddToWorkflow'
import StartNewWorkflow from './StartNewWorkflow'
import WhereUsedList from './WhereUsedList'

/**
 * The Use it tab (design 3.3): put a published agent to work. Start a new
 * workflow with it, add it to an existing workflow, try it now, see where it
 * is used and where changes to it apply. Every action is one Use-it route
 * (contracts/agent-builder/use-api.md); the server checks the agent is
 * published and that the person may create or change workflows, and says so
 * in plain words when not.
 */
export default function UseItTab({ slug }: AgentTabProps) {
  const { t } = useLingui()
  const { agent, goToTab } = useAgentDetail()
  // A hint only: the server refuses with `agent_not_published` either way.
  const draftOnly = agent?.status === 'draft'

  return (
    <div className='space-y-5' data-testid='use-it-tab'>
      {draftOnly ? (
        <div
          className='rounded-xl border border-orange-4 bg-orange-2 p-3 text-13 text-orange-11'
          data-testid='use-not-published'
          role='note'
        >
          {t`This agent is not published yet. A workflow always runs the published version, so publish it first.`}
        </div>
      ) : null}

      <div className='grid gap-4 lg:grid-cols-2'>
        <StartNewWorkflow slug={slug} />
        <AddToWorkflow slug={slug} />
      </div>

      <section
        aria-label={t`Try it now`}
        className='flex flex-wrap items-center justify-between gap-3 rounded-xl border border-gray-4 bg-surface p-4'
      >
        <div>
          <h3 className='text-14 font-semibold text-gray-12'>{t`Try it now`}</h3>
          <p className='text-12 text-gray-10'>
            {t`Give the agent an input and read its answer. Nothing is sent and no workflow starts.`}
          </p>
        </div>
        <Button
          color='gray'
          data-testid='use-try-now'
          label={t`Open Try it`}
          variant='outline'
          onClick={() => goToTab('try')}
        />
      </section>

      <section
        aria-label={t`Where changes apply`}
        className='space-y-1 rounded-xl border border-gray-4 bg-surface-muted p-4 text-13 text-gray-11'
        data-testid='use-edit-scope'
      >
        <h3 className='text-14 font-semibold text-gray-12'>{t`Where changes apply`}</h3>
        <p>
          {t`Changes you publish here reach every workflow that uses this agent.`}
        </p>
        <p>
          {t`To change the agent for one workflow only, open that workflow, select the agent step and choose "This workflow only" under "Changes apply to". That workflow then gets its own copy.`}
        </p>
      </section>

      <WhereUsedList slug={slug} />

      <section aria-label={t`Coming next`} className='space-y-2'>
        <h3 className='text-14 font-semibold text-gray-12'>{t`Coming next`}</h3>
        <div className='grid gap-3 md:grid-cols-3'>
          {[
            t`Call it from your own systems through the API`,
            t`Put it on your website`,
            t`Use it from coding assistants`,
          ].map((text) => (
            <div
              className='rounded-xl border border-dashed border-gray-5 p-3 text-12 text-gray-10'
              key={text}
            >
              {text}
            </div>
          ))}
        </div>
      </section>
    </div>
  )
}
