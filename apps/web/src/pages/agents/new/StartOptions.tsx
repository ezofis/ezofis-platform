import { useLingui } from '@lingui/react/macro'
import { Link } from '@tanstack/react-router'
import Icon from '@/components/base/icon/Icon'
import InfoCard from '@/components/base/InfoCard'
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

/** A strip on the top edge: the recommended start stands out without looking selected. */
const recommendedClass = 'border-t-4 border-t-primary-8'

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
        {o.recommended && (
          <span className='inline-flex items-center gap-1 rounded-full bg-primary-9 px-2.5 py-1 text-11 font-semibold text-white shadow-sm'>
            <Icon className='size-3' name='lucide:star' />
            {t`Recommended`}
          </span>
        )}
      </div>
      <h3 className='mt-3 text-15 font-semibold text-gray-13'>{o.title}</h3>
      <p className='mt-1 text-13 text-gray-11'>{o.description}</p>
      <ul className='mt-3 flex-1 space-y-2 border-t border-gray-3 pt-3'>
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
      <span className='mt-4 inline-flex items-center gap-1 self-end text-13 font-semibold text-primary-9'>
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
        'animate-in fade-in slide-in-from-bottom-2 w-full space-y-6 duration-300',
        widthOf(),
      )}
    >
      <div className='flex flex-col items-center gap-2 text-center'>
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
              key={o.mode}
              data-view-only
              className={cn(
                cardClass,
                o.recommended && recommendedClass,
                'cursor-not-allowed opacity-60',
              )}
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
                o.recommended && recommendedClass,
                'hover:-translate-y-0.5 hover:border-primary-6 hover:shadow-md focus-visible:outline-2 focus-visible:outline-primary-8 active:scale-[0.99]',
              )}
            >
              {body(o)}
            </Link>
          ),
        )}
      </div>

      <InfoCard
        className='rounded-xl'
        description=''
        footer={<NextSteps />}
        icon='lucide:route'
        showAccent={false}
        title={t`What happens next`}
      />
    </div>
  )
}

StartOptions.displayName = 'StartOptions'
export default StartOptions
