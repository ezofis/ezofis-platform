import { useLingui } from '@lingui/react/macro'
import Icon from '@/components/base/icon/Icon'
import cn from '@/utils/cn'

interface Props {
  className?: string
}

/** What happens after any start: a draft, tried, then published after its evaluation. */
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
    <ol className={cn('grid gap-4 md:grid-cols-3', className)}>
      {steps.map((s, i) => (
        <li className='flex gap-3' key={s.title}>
          <div className='flex size-8 shrink-0 items-center justify-center rounded-full border border-gray-3 bg-surface text-gray-11 shadow-xs'>
            <Icon className='size-4' name={s.icon} />
          </div>
          <div className='min-w-0 space-y-0.5'>
            <p className='text-13 font-medium text-gray-13'>
              <span className='text-gray-10'>{i + 1}.</span> {s.title}
            </p>
            <p className='text-12 text-gray-11'>{s.description}</p>
          </div>
        </li>
      ))}
    </ol>
  )
}

NextSteps.displayName = 'NextSteps'
export default NextSteps
