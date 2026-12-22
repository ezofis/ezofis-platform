import { useLingui } from '@lingui/react/macro'
import Icon from '@/components/base/icon/Icon'
import cn from '@/utils/cn'

interface Props {
  /** How many test cases the agent has now, and how many it needs before a first version. */
  cases: number
  minimum: number
  /** An evaluation has finished on the current agent and it passes. */
  passed: boolean
  /** An evaluation has run on the current agent. */
  ran: boolean
  running: boolean
}

/** Three plain steps that tell a first-time person what to do on this tab, with the current one marked. */
const EvalGuide = ({ cases, minimum, passed, ran, running }: Props) => {
  const { t } = useLingui()
  const enough = cases >= minimum
  const left = Math.max(0, minimum - cases)
  const steps = [
    {
      body: t`A test set is a named group of examples, like “Everyday invoices”. Type a name in the box below and press Create.`,
      done: cases > 0,
      title: t`Make a test set`,
    },
    {
      body: enough
        ? t`You have ${cases} test cases. That is enough.`
        : t`Each case is one example and the answer you expect. Add ${left} more (you need ${minimum} in total, you have ${cases}).`,
      done: enough,
      title: t`Add test cases`,
    },
    {
      body: passed
        ? t`The agent passed. You can publish it now.`
        : running
          ? t`Running the test cases. This can take a minute.`
          : ran
            ? t`Not passed yet. Check the results below, fix the agent, then run again.`
            : t`Press “Run all cases”. The agent answers every example and we compare it with what you expected.`,
      done: passed,
      title: t`Run the evaluation`,
    },
  ]
  const current = steps.findIndex((s) => !s.done)

  return (
    <section
      aria-label={t`How to evaluate`}
      className='rounded-xl border border-primary-4 bg-primary-2 p-4'
      data-testid='eval-guide'
    >
      <h3 className='text-14 font-semibold text-gray-13'>
        {t`Check your agent before you publish it`}
      </h3>
      <p className='mt-0.5 text-13 text-gray-11'>
        {t`Give the agent some examples where you already know the right answer. If it gets enough of them right, you can publish it.`}
      </p>
      <ol className='mt-3 grid gap-3 sm:grid-cols-3'>
        {steps.map((s, i) => (
          <li
            key={s.title}
            className={cn(
              'flex gap-3 rounded-lg border p-3',
              i === current
                ? 'border-primary-8 bg-surface'
                : 'border-transparent bg-surface/60',
            )}
          >
            <span
              className={cn(
                'flex size-6 shrink-0 items-center justify-center rounded-full text-12 font-semibold',
                s.done
                  ? 'bg-green-9 text-surface'
                  : i === current
                    ? 'bg-primary-9 text-surface'
                    : 'bg-gray-4 text-gray-11',
              )}
            >
              {s.done ? (
                <Icon className='size-3.5 stroke-[3]' name='lucide:check' />
              ) : (
                i + 1
              )}
            </span>
            <div className='min-w-0'>
              <p className='text-13 font-semibold text-gray-13'>
                {s.title}
                {i === current ? (
                  <span className='ml-2 rounded-full bg-primary-3 px-2 py-0.5 text-11 font-medium text-primary-11'>
                    {t`Do this now`}
                  </span>
                ) : null}
              </p>
              <p className='mt-0.5 text-12 text-gray-11'>{s.body}</p>
            </div>
          </li>
        ))}
      </ol>
    </section>
  )
}

export default EvalGuide
