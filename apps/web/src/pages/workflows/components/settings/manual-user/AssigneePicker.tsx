import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import Icon from '@/components/base/icon/Icon'
import type { HumanTaskSectionProps } from './GeneralTab'
import PlainWords from '../../panel-shell/PlainWords'
import useAssigneeMethods from './useAssigneeMethods'

/**
 * "Who should get this task?" in the tabbed panel: the ways already in use as
 * cards, and an "Add who" chooser for the rest. Adding or removing one turns
 * its switch on or off, exactly as the switch list does.
 */
export default function AssigneePicker({
  isStart = false,
  ...props
}: HumanTaskSectionProps & {
  /** On the start step, the people found can start a request. */
  isStart?: boolean
}) {
  const { t } = useLingui()
  const methods = useAssigneeMethods(props)
  const added = methods.filter((m) => m.enabled)
  const available = methods.filter((m) => !m.enabled)
  const [choosing, setChoosing] = useState(false)

  const who = added.map((m) => m.summary).join('; ')
  const summary =
    added.length === 0
      ? isStart
        ? t`Nobody can start this workflow yet.`
        : t`Nobody gets this task yet.`
      : isStart
        ? t`A request can be started by ${who}.`
        : t`The task goes to ${who}.`

  return (
    <div className='flex flex-col gap-3'>
      {added.map((method) => {
        const title = method.title
        return (
          <div
            className='animate-in fade-in slide-in-from-top-1 flex flex-col gap-2.5 rounded-lg border border-gray-3 bg-surface p-3 duration-200'
            key={method.key}
          >
            <div className='flex items-center gap-2.5'>
              <span className='flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary-2'>
                <Icon className={method.iconClassName} name={method.icon} />
              </span>
              <span className='flex min-w-0 flex-1 flex-col'>
                <span className='text-13 font-semibold text-gray-13'>
                  {method.title}
                </span>
                <span className='text-12 text-gray-10'>
                  {method.description}
                </span>
              </span>
              <IconButton
                ariaLabel={t`Remove ${title}`}
                color='red'
                icon='lucide:trash-2'
                size='lg'
                tooltip={t`Remove`}
                variant='ghost'
                onClick={() => method.setEnabled(false)}
              />
            </div>
            {method.content}
          </div>
        )
      })}

      {added.length === 0 && (
        <div className='flex items-center gap-2 rounded-lg border border-red-6 bg-red-2 p-3 text-12 text-red-11'>
          <Icon className='size-4 shrink-0' name='lucide:circle-alert' />
          {isStart
            ? t`Nobody can start this workflow yet. Add at least one way to pick who can.`
            : t`Nobody gets this task yet. Add at least one way to pick a person.`}
        </div>
      )}

      {choosing ? (
        <div className='animate-in fade-in slide-in-from-top-1 flex flex-col gap-2 rounded-xl border border-primary-9 bg-primary-1 p-3 duration-200'>
          <div className='flex items-center'>
            <span className='flex-1 text-13 font-semibold text-gray-13'>
              {t`How should we pick the person?`}
            </span>
            <IconButton
              ariaLabel={t`Close`}
              color='gray'
              icon='lucide:x'
              size='md'
              variant='ghost'
              onClick={() => setChoosing(false)}
            />
          </div>
          {available.length === 0 ? (
            <p className='text-12 text-gray-10'>
              {t`Every way of picking a person is already added.`}
            </p>
          ) : (
            <div className='grid grid-cols-1 gap-1.5 sm:grid-cols-2'>
              {available.map((method) => (
                <button
                  className='flex items-start gap-2 rounded-lg border border-gray-3 bg-surface p-2.5 text-left transition-all duration-200 hover:border-primary-5 hover:bg-surface-hover active:scale-[0.99]'
                  key={method.key}
                  type='button'
                  onClick={() => {
                    method.setEnabled(true)
                    setChoosing(false)
                  }}
                >
                  <Icon
                    className={`mt-px shrink-0 ${method.iconClassName}`}
                    name={method.icon}
                  />
                  <span className='flex flex-col gap-0.5'>
                    <span className='text-12 font-semibold text-gray-13'>
                      {method.title}
                    </span>
                    <span className='text-11 leading-snug text-gray-10'>
                      {method.description}
                    </span>
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      ) : (
        available.length > 0 && (
          <Button
            className='self-start'
            color='primary'
            icon='lucide:plus'
            size='sm'
            variant='outline'
            onClick={() => setChoosing(true)}
          >
            {t`Add who`}
          </Button>
        )
      )}

      <PlainWords>{summary}</PlainWords>
    </div>
  )
}
