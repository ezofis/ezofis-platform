import { useLingui } from '@lingui/react/macro'
import { Link } from '@tanstack/react-router'
import Badge from '@/components/base/Badge'
import Icon from '@/components/base/icon/Icon'
import AiBrandIcon from '@/components/common/AiBrandIcon'
import cn from '@/utils/cn'
import NextSteps from './NextSteps'
import { type NewAgentMode, widthOf } from './widthOf'

interface Props {
  viewOnly?: boolean
}

interface StartOption {
  description: string
  icon: string
  mode: NewAgentMode
  points: string[]
  title: string
  recommended?: boolean
}

const cardClass =
  'group relative flex h-full flex-col rounded-xl border border-gray-3 bg-surface-primary p-5 text-left shadow-xs transition-all duration-200'

/** The three ways to start a new agent, and what happens after. */
const StartOptions = ({ viewOnly }: Props) => {
  const { t } = useLingui()
  const options: StartOption[] = [
    {
      description: t`Ready-made agents from EZOFIS with rules and test cases.`,
      icon: 'lucide:layout-template',
      mode: 'template',
      points: [
        t`Sample rules, tables and test cases`,
        t`Your own copy to change as you like`,
      ],
      recommended: true,
      title: t`From a template`,
    },
    {
      description: t`Describe what it should do and add rules step by step.`,
      icon: 'lucide:file-plus-2',
      mode: 'blank',
      points: [
        t`Works on a request, or chats and fills a form`,
        t`Reads form details, documents or both`,
      ],
      title: t`From blank`,
    },
    {
      description: t`Paste or upload a YAML or JSON definition exported from another agent.`,
      icon: 'lucide:file-up',
      mode: 'import',
      points: [
        t`Copy an agent from another account`,
        t`Checked before anything is created`,
      ],
      title: t`Import a definition`,
    },
  ]

  const body = (o: StartOption) => (
    <>
      <div className='flex items-start justify-between gap-2'>
        <div className='flex size-11 items-center justify-center rounded-xl border border-gray-3 bg-gray-2 text-gray-11 transition-colors group-hover:border-primary-5 group-hover:bg-primary-2 group-hover:text-primary-11'>
          <Icon className='size-5' name={o.icon} />
        </div>
        {o.recommended && <Badge color='purple' label={t`Recommended`} />}
      </div>
      <h3 className='mt-4 text-15 font-semibold text-gray-13'>{o.title}</h3>
      <p className='mt-1 text-13 text-gray-11'>{o.description}</p>
      <ul className='mt-4 flex-1 space-y-2 border-t border-gray-3 pt-4'>
        {o.points.map((p) => (
          <li className='flex items-start gap-2 text-12 text-gray-11' key={p}>
            <Icon
              className='mt-0.5 size-3.5 shrink-0 text-green-9'
              name='lucide:check'
            />
            <span>{p}</span>
          </li>
        ))}
      </ul>
      <span className='mt-5 inline-flex items-center gap-1 text-13 font-semibold text-primary-9'>
        {t`Start`}
        <Icon
          className='size-4 transition-transform group-hover:translate-x-0.5'
          name='lucide:arrow-right'
        />
      </span>
    </>
  )

  return (
    <div
      className={cn(
        'animate-in fade-in slide-in-from-bottom-2 w-full space-y-8 duration-300',
        widthOf(),
      )}
    >
      <div className='flex flex-col items-center gap-3 text-center'>
        <div className='flex size-12 items-center justify-center rounded-2xl bg-purple-2 text-purple-11'>
          <AiBrandIcon className='size-6' variant='outline-purple' />
        </div>
        <h1 className='text-xl font-semibold text-gray-12 md:text-2xl'>
          {t`How do you want to build your agent?`}
        </h1>
        <p className='text-13 text-gray-10'>
          {t`Pick how you want to start. You can change everything later.`}
        </p>
      </div>

      <div className='grid gap-4 md:grid-cols-3'>
        {options.map((o) =>
          viewOnly ? (
            <div
              aria-disabled='true'
              className={cn(cardClass, 'cursor-not-allowed opacity-60')}
              key={o.mode}
              data-view-only
            >
              {body(o)}
            </div>
          ) : (
            <Link
              key={o.mode}
              params={{ mode: o.mode }}
              to='/agents/new/$mode'
              className={cn(
                cardClass,
                'hover:-translate-y-0.5 hover:border-primary-6 hover:shadow-md focus-visible:outline-2 focus-visible:outline-primary-8 active:scale-[0.99]',
              )}
            >
              {body(o)}
            </Link>
          ),
        )}
      </div>

      <section className='space-y-4 rounded-xl border border-gray-3 bg-gray-1 p-5'>
        <h3 className='text-13 font-semibold text-gray-13'>
          {t`What happens next`}
        </h3>
        <NextSteps />
      </section>
    </div>
  )
}

StartOptions.displayName = 'StartOptions'
export default StartOptions
