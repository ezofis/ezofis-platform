import { useLingui } from '@lingui/react/macro'
import { useNavigate, useRouterState } from '@tanstack/react-router'
import { useEffect } from 'react'
import Badge from '@/components/base/Badge'
import Button from '@/components/base/button/Button'
import cn from '@/utils/cn'
import {
  agentFromPath,
  GUIDE_STEPS,
  type GuideStepId,
  isOnStepPage,
  LAST_STEP,
  navigationFor,
  rememberGuideDismissed,
} from './guideModel'
import useAgentGuide from './useAgentGuide'
import useGuideDismissKey from './useGuideDismissKey'

/**
 * Guided first agent, shown inline at the top of the Agents pages (no floating
 * layer: the page reflows, and the real tabs stay usable underneath). Each step
 * opens the real page; the person does the work there and comes back with Next.
 */
const AgentGuide = () => {
  const { t } = useLingui()
  const navigate = useNavigate()
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const { adopt, back, close, next, open, slug, step } = useAgentGuide()
  const key = useGuideDismissKey()

  // The agent made from the template becomes the guide's agent as soon as its page opens.
  const onAgent = agentFromPath(pathname)
  useEffect(() => {
    if (open && !slug && onAgent) adopt(onAgent.slug)
  }, [adopt, onAgent, open, slug])

  if (!open) return null

  const copy: Record<
    GuideStepId,
    { action: string; body: string; title: string }
  > = {
    check: {
      action: t`Open Evaluation`,
      body: t`Run the evaluation on all the test cases. When the bar at the top says it passes, publish it. Then add it to a workflow from Use it.`,
      title: t`Check it and publish`,
    },
    instruct: {
      action: t`Open Instructions`,
      body: t`Instructions are a note to a new colleague: what the agent reads, what it decides, and when to ask a person. Change the wording to match how your company works.`,
      title: t`Tell it what to do`,
    },
    rules: {
      action: t`Open Skills`,
      body: t`Put exceptions in Skills and numbers in Tables, such as approval limits. The agent looks numbers up instead of guessing, and Checks stop answers that break your rules.`,
      title: t`Add a rule and a limit`,
    },
    start: {
      action: t`Open the templates`,
      body: t`Pick a ready-made agent, for example Purchase request triage. You get your own draft copy with sample rules, a limits table and test cases. Nothing runs in your workflows until you publish it.`,
      title: t`Start from a template`,
    },
    try: {
      action: t`Open Try it`,
      body: t`Paste a sample request and run it. You see the decision, the reasons and which checks passed. Save a good run as a test case.`,
      title: t`Try it`,
    },
  }

  const current = GUIDE_STEPS[step]
  const text = copy[current.id]
  const here = isOnStepPage(step, pathname)
  const waitingForAgent = step > 0 && !slug
  const stepNumber = step + 1
  const stepCount = GUIDE_STEPS.length

  const show = () => navigate(navigationFor(step, slug))
  const dismiss = () => {
    rememberGuideDismissed(key, true)
    close()
  }

  return (
    <section
      aria-label={t`Guided first agent`}
      className='animate-in fade-in slide-in-from-top-1 mx-6 mt-4 rounded-lg border border-primary-6 bg-primary-2 p-4'
      data-testid='agent-guide'
    >
      <div className='flex gap-1.5' aria-hidden>
        {GUIDE_STEPS.map((s, i) => (
          <span
            key={s.id}
            className={cn(
              'h-1.5 flex-1 rounded-full',
              i <= step ? 'bg-primary-9' : 'bg-gray-4',
            )}
          />
        ))}
      </div>
      <div className='mt-3 flex flex-wrap items-center gap-2'>
        <span className='text-12 text-gray-11'>
          {t`Step ${stepNumber} of ${stepCount}`}
        </span>
        {here && <Badge color='green' label={t`You are here`} />}
      </div>
      <h2 className='mt-1 text-15 font-semibold text-gray-13'>{text.title}</h2>
      <p className='mt-1 max-w-3xl text-13 text-gray-12'>{text.body}</p>
      {waitingForAgent && (
        <p className='mt-1 text-13 text-gray-11'>
          {t`First make your copy of a template; the guide then follows that agent.`}
        </p>
      )}
      <div className='mt-3 flex flex-wrap items-center gap-2'>
        <Button
          color='gray'
          disabled={step === 0}
          label={t`Back`}
          size='sm'
          variant='outline'
          onClick={back}
        />
        <Button
          color={here ? 'gray' : 'primary'}
          label={waitingForAgent ? t`Open the templates` : text.action}
          size='sm'
          variant={here ? 'outline' : 'solid'}
          onClick={show}
        />
        <Button
          disabled={waitingForAgent}
          label={step === LAST_STEP ? t`Finish` : t`Next`}
          size='sm'
          variant={here ? 'solid' : 'subtle'}
          onClick={next}
        />
        <span className='flex-1' />
        <Button
          color='gray'
          label={t`Close guide`}
          size='sm'
          variant='subtle'
          onClick={close}
        />
        <Button
          color='gray'
          label={t`Don't show again`}
          size='sm'
          variant='subtle'
          onClick={dismiss}
        />
      </div>
    </section>
  )
}

AgentGuide.displayName = 'AgentGuide'
export default AgentGuide
