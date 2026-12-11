import { useLingui } from '@lingui/react/macro'
import { Fragment } from 'react'
import Icon from '@/components/base/icon/Icon'
import cn from '@/utils/cn'

interface Props {
  className?: string
}

/** Staggers each step's entrance so the chain reads left to right. */
const DELAY = ['delay-0', 'delay-100', 'delay-200']

/**
 * What happens after any start: a draft, tried, then published after its
 * evaluation. Small cards chained by arrow badges.
 */
const NextSteps = ({ className }: Props) => {
  const { t } = useLingui()
  const steps = [
    {
      description: t`It starts as a draft. Nothing runs in your workflows yet.`,
      icon: 'lucide:file-pen-line',
      title: t`Create a draft`,
    },
    {
      description: t`Try it on real requests and save good answers as test cases.`,
      icon: 'lucide:flask-conical',
      title: t`Try and test`,
    },
    {
      description: t`It goes live only after it passes its evaluation.`,
      icon: 'lucide:rocket',
      title: t`Evaluate and publish`,
    },
  ]
  return (
    <ol
      className={cn(
        'flex flex-col items-stretch gap-2 py-0.5 md:flex-row',
        className,
      )}
    >
      {steps.map((s, i) => {
        const number = i + 1
        return (
          <Fragment key={s.title}>
            {i > 0 && (
              <li
                aria-hidden='true'
                className='flex items-center justify-center'
              >
                <span className='flex size-6 items-center justify-center rounded-full bg-blue-9 text-white shadow-xs'>
                  <Icon
                    className='size-3.5 rotate-90 md:rotate-0'
                    name='lucide:arrow-right'
                  />
                </span>
              </li>
            )}
            <li
              className={cn(
                'animate-in fade-in slide-in-from-left-1 fill-mode-both flex flex-1 gap-3 rounded-lg border border-blue-4 bg-surface p-3 shadow-xs duration-300',
                DELAY[i],
              )}
            >
              <span className='flex size-8 shrink-0 items-center justify-center rounded-lg bg-blue-2 text-blue-11'>
                <Icon className='size-4' name={s.icon} />
              </span>
              <div className='min-w-0'>
                <p className='text-13 font-semibold text-gray-13'>
                  <span className='text-blue-11'>{number}.</span> {s.title}
                </p>
                <p className='mt-0.5 text-12 leading-relaxed font-normal text-gray-11'>
                  {s.description}
                </p>
              </div>
            </li>
          </Fragment>
        )
      })}
    </ol>
  )
}

NextSteps.displayName = 'NextSteps'
export default NextSteps
