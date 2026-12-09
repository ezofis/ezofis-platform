import { useLingui } from '@lingui/react/macro'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import Icon from '@/components/base/icon/Icon'
import type { HumanTaskSectionProps } from './GeneralTab'
import PlainWords from '../../panel-shell/PlainWords'
import useAssigneeMethods from './useAssigneeMethods'

/** "a, b and c", as the design's plain-words line joins them. */
const joinWho = (parts: string[], and: string) =>
  parts.length > 1
    ? `${parts.slice(0, -1).join(', ')} ${and} ${parts[parts.length - 1]}`
    : (parts[0] ?? '')

/** The design's "+ Add who" button, for the card header; hidden while the chooser is open or nothing is left to add. */
export function AddWhoButton({
  choosing,
  onChoose,
  ...props
}: HumanTaskSectionProps & { choosing: boolean; onChoose: () => void }) {
  const { t } = useLingui()
  const methods = useAssigneeMethods(props)
  if (choosing || methods.every((m) => m.enabled)) return null
  return (
    <Button
      className='border-primary-4 bg-primary-1'
      color='primary'
      icon='lucide:plus'
      label={t`Add who`}
      size='sm'
      variant='outline'
      onClick={onChoose}
    />
  )
}

/**
 * "Who should get this task?" in the tabbed panel: the ways already in use as
 * cards, and an "Add who" chooser for the rest. Adding or removing one turns
 * its switch on or off, exactly as the switch list does. The "Add who" button
 * itself sits in the card header (AddWhoButton), so the chooser's open state
 * comes from the panel.
 */
export default function AssigneePicker({
  choosing,
  isStart = false,
  onChoosingChange,
  ...props
}: HumanTaskSectionProps & {
  choosing: boolean
  /** On the start step, the people found can start a request. */
  isStart?: boolean
  onChoosingChange: (choosing: boolean) => void
}) {
  const { t } = useLingui()
  const methods = useAssigneeMethods(props)
  const added = methods.filter((m) => m.enabled)
  const available = methods.filter((m) => !m.enabled)
  const setChoosing = onChoosingChange

  const who = joinWho(
    added.map((m) => m.summary),
    t`and`,
  )
  // Our own phrases start lower-case ("the requester"); people's names stay as they are.
  const Who =
    added[0]?.key === 'isUserEnabled'
      ? who
      : who.charAt(0).toUpperCase() + who.slice(1)
  const summary =
    added.length === 0
      ? isStart
        ? t`Nobody can start this workflow yet.`
        : t`Nobody will get this task yet.`
      : isStart
        ? t`A request can be started by ${who}.`
        : t`${Who} will get this task.`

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
              <span className='flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary-2 text-wf-brand'>
                <Icon className='size-4' name={method.icon} />
              </span>
              <span className='flex min-w-0 flex-1 flex-col'>
                <span className='text-13 font-semibold text-gray-13'>
                  {method.title}
                </span>
                <span className='text-12 text-gray-10'>
                  {method.countLabel ?? method.description}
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

      {choosing && (
        <div className='animate-in fade-in slide-in-from-top-1 flex flex-col gap-2 rounded-xl border-[1.5px] border-primary-9 bg-primary-1 p-3 duration-200'>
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
                  <span className='flex size-7 shrink-0 items-center justify-center rounded-md bg-primary-2 text-wf-brand'>
                    <Icon className='size-3.5' name={method.icon} />
                  </span>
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
      )}

      <PlainWords>{summary}</PlainWords>
    </div>
  )
}
