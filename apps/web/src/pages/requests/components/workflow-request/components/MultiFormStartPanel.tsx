import type { ReactNode } from 'react'
import { useLingui } from '@lingui/react/macro'
import { useEffect, useMemo, useState } from 'react'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import Icon from '@/components/base/icon/Icon'
import Tab from '@/components/base/tabs/Tab'
import Tabs from '@/components/base/tabs/Tabs'
import {
  effectiveMaxPick,
  type MultiFormItem,
  requesterPicksForms,
  sameFormId,
} from '@/pages/workflows/utils/multiForm'
import cn from '@/utils/cn'
import type { ConnectedFormsState } from '../hooks/useConnectedForms'
import { getMissingMandatoryFieldIds } from '../utils/fieldRendering'
import WorkflowFormRenderer from '../WorkflowFormRenderer'

interface Props {
  activeFormId: string
  connected: ConnectedFormsState
  /** The workflow's first form, rendered by the existing single-form view. */
  firstForm: ReactNode
  hasAttemptedSubmit: boolean
  submitAttempt: number
  currentActivityId?: string
  /** Checks a form's required fields before leaving its tab; false keeps the requester there. */
  canLeaveForm?: (formId: string) => boolean
  onActiveFormChange: (formId: string) => void
}

// Cards enter one after another.
const STAGGER = ['delay-0', 'delay-75', 'delay-150', 'delay-200', 'delay-300']

// Card text: one line with an ellipsis; the card grows to show it all on hover or keyboard focus.
const EXPAND_ON_HOVER =
  'truncate group-hover:break-words group-hover:whitespace-normal group-focus-visible:break-words group-focus-visible:whitespace-normal'

/**
 * New request on a multi-form workflow. Only the optional forms are cards: the main form and other
 * required forms are always included, so they show only as tabs.
 * - Nothing picked yet: the cards sit in the middle of the page, with no tabs.
 * - Pick one (limit 1): the cards close and the tabs open; "Change" brings the cards back.
 * - Pick several: the cards move to a compact row on top, with the tabs below.
 */
const MultiFormStartPanel = ({
  activeFormId,
  canLeaveForm,
  connected,
  currentActivityId,
  firstForm,
  hasAttemptedSubmit,
  submitAttempt,
  onActiveFormChange,
}: Props) => {
  const { t } = useLingui()
  const { settings } = connected
  const picks = requesterPicksForms(settings)
  const single = settings.pickMode === 'SINGLE'
  const max = effectiveMaxPick(settings)
  // Single choice: the requester reopened the cards with "Change".
  const [changing, setChanging] = useState(false)

  // A submit attempt moves to the form that needs attention, so the cards close.
  useEffect(() => setChanging(false), [submitAttempt])

  const nameOf = (formId: string) => connected.names[formId] || t`Form`
  const active =
    connected.fillIds.find((id) => sameFormId(id, activeFormId)) ??
    connected.fillIds[0] ??
    ''
  // Back / Continue step through the tabs in order.
  const activeIndex = connected.fillIds.findIndex((id) =>
    sameFormId(id, active),
  )
  const prevId = activeIndex > 0 ? connected.fillIds[activeIndex - 1] : ''
  const nextId =
    activeIndex >= 0 && activeIndex < connected.fillIds.length - 1
      ? connected.fillIds[activeIndex + 1]
      : ''
  const stepNumber = activeIndex + 1
  // Tabs, Back and Continue all stop on the current form until its required fields are filled.
  const goTo = (formId: string) => {
    if (sameFormId(formId, active)) return
    if (canLeaveForm && !canLeaveForm(active)) return
    onActiveFormChange(formId)
  }
  const stepTotal = connected.fillIds.length
  const activeExtra = connected.extraForms.find((f) =>
    sameFormId(f.formId, active),
  )

  const activeMissing = useMemo(
    () =>
      activeExtra
        ? getMissingMandatoryFieldIds(
            [],
            activeExtra.panels,
            activeExtra.model,
            {
              formRules: activeExtra.rules,
            },
          )
        : new Set<string>(),
    [activeExtra],
  )

  const cardForms = settings.forms.filter((f) => !f.required)
  const pickedForms = cardForms.filter((f) =>
    connected.picked.some((id) => sameFormId(id, f.formId)),
  )
  const pickedCount = pickedForms.length
  // At the limit, the other cards rest dimmed instead of failing on submit.
  const atLimit = !single && max !== null && pickedCount >= max

  const choosing = picks && (pickedCount === 0 || changing)
  const showTopCards = picks && !choosing && !single

  const question =
    settings.question.trim() || t`Which forms do you want to fill?`

  const pick = (formId: string, checked: boolean) => {
    if (single) {
      // Picking the current form again just closes the cards.
      if (!checked) connected.togglePick(formId)
      setChanging(false)
    } else {
      connected.togglePick(formId)
    }
    // Leaving the centered cards opens the main form tab first; picks in the top row keep the
    // current tab (unpicking it falls back to the first tab).
    if (choosing) onActiveFormChange(connected.firstFormId)
  }

  const counter = !single && max !== null && (
    <span
      className={cn(
        'inline-flex shrink-0 items-center gap-2 rounded-full border px-2.5 py-0.5 text-12 font-medium transition-colors duration-200',
        pickedCount === 0
          ? 'border-gray-4 bg-gray-1 text-gray-10'
          : atLimit
            ? 'border-green-6 bg-green-2 text-green-11'
            : 'border-primary-5 bg-primary-1 text-primary-11',
      )}
    >
      <span className='flex items-center gap-1'>
        {Array.from({ length: max }, (_, i) => (
          <span
            key={i}
            className={cn(
              'size-1.5 rounded-full transition-colors duration-300',
              i < pickedCount
                ? atLimit
                  ? 'bg-green-9'
                  : 'bg-primary-9'
                : 'bg-gray-5',
            )}
          />
        ))}
      </span>
      {t`${pickedCount} of ${max} picked`}
    </span>
  )

  const renderCard = (f: MultiFormItem, index: number, compact: boolean) => {
    const checked = connected.isFilled(f.formId)
    const blocked = !checked && atLimit
    const description = connected.descriptions[f.formId]
    return (
      <button
        aria-checked={checked}
        aria-disabled={blocked}
        key={f.formId}
        role={single ? 'radio' : 'checkbox'}
        type='button'
        className={cn(
          'group animate-in fade-in slide-in-from-bottom-2 fill-mode-both relative flex min-w-0 items-center rounded-xl border text-left duration-300 outline-none',
          'transition-[border-color,background-color,box-shadow,transform,opacity] focus-visible:ring-2 focus-visible:ring-primary-5 focus-visible:ring-offset-1',
          compact ? 'gap-2.5 px-3 py-2' : 'min-h-20 gap-3.5 px-4 py-4',
          STAGGER[Math.min(index, STAGGER.length - 1)],
          checked
            ? 'cursor-pointer border-primary-7 bg-primary-1 shadow-sm ring-1 ring-primary-7 active:scale-[0.98]'
            : blocked
              ? 'cursor-not-allowed border-gray-3 bg-surface opacity-55'
              : 'cursor-pointer border-gray-4 bg-surface hover:-translate-y-0.5 hover:border-primary-6 hover:shadow-md active:translate-y-0 active:scale-[0.98]',
        )}
        title={
          blocked
            ? t`You can pick up to ${max} forms. Untick one to pick this.`
            : undefined
        }
        onClick={() => {
          if (blocked) return
          pick(f.formId, checked)
        }}
      >
        <span
          className={cn(
            'flex shrink-0 items-center justify-center rounded-lg transition-colors duration-200',
            compact ? 'size-8' : 'size-10',
            checked
              ? 'bg-primary-9 text-white'
              : 'bg-gray-2 text-gray-10 group-hover:bg-primary-2 group-hover:text-primary-11',
          )}
        >
          <Icon
            className={compact ? 'size-4' : 'size-5'}
            name='lucide:file-text'
          />
        </span>
        <span className='flex min-w-0 flex-1 flex-col gap-0.5'>
          {/* One line with "…"; hovering (or focusing) the card opens the full text in place. */}
          <span
            className={cn(
              EXPAND_ON_HOVER,
              'font-medium text-gray-12',
              compact ? 'text-13 leading-5' : 'text-14 leading-5',
            )}
          >
            {nameOf(f.formId)}
          </span>
          <span
            className={cn(EXPAND_ON_HOVER, 'text-12 leading-4 text-gray-10')}
          >
            {description || t`Pick this form if it applies to you.`}
          </span>
        </span>
        <span
          className={cn(
            'flex size-5 shrink-0 items-center justify-center border transition-all duration-200',
            single ? 'rounded-full' : 'rounded-md',
            checked
              ? 'scale-100 border-primary-9 bg-primary-9 text-white'
              : 'border-gray-6 bg-surface group-hover:border-primary-7',
          )}
        >
          {checked &&
            (single ? (
              <span className='animate-in zoom-in-50 size-2 rounded-full bg-white duration-200' />
            ) : (
              <Icon
                className='animate-in zoom-in-50 size-3.5 duration-200'
                name='lucide:check'
              />
            ))}
        </span>
      </button>
    )
  }

  // 1. Choosing: the cards in the middle of the page, no tabs yet.
  if (choosing) {
    return (
      <div className='flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto'>
        <section
          className='animate-in fade-in zoom-in-95 m-auto flex w-full max-w-4xl flex-col gap-5 px-6 py-10 duration-300'
          key='chooser'
        >
          <div className='flex flex-col items-center gap-1.5 text-center'>
            <h2 className='text-20 leading-7 font-semibold text-gray-12'>
              {question}
            </h2>
            {counter}
          </div>

          <div
            className='grid grid-cols-[repeat(auto-fit,minmax(min(100%,16rem),1fr))] items-start gap-3'
            role={single ? 'radiogroup' : 'group'}
          >
            {cardForms.map((f, index) => renderCard(f, index, false))}
          </div>
        </section>
      </div>
    )
  }

  // 2. Filling: the form tabs (single choice: a back icon before them reopens the cards;
  // several: the cards stay in a compact row on top).
  const showBack = picks && single && pickedForms.length > 0
  return (
    <div className='flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden'>
      {showTopCards && (
        <section
          className='animate-in fade-in slide-in-from-bottom-6 flex shrink-0 flex-col gap-3 border-b border-gray-3 bg-surface px-6 py-4 duration-500'
          key='top-cards'
        >
          <div className='flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5'>
            <h2 className='min-w-0 text-14 leading-5 font-semibold text-gray-12'>
              {question}
            </h2>
            {counter}
          </div>
          <div
            className='grid grid-cols-[repeat(auto-fit,minmax(min(100%,13rem),1fr))] items-start gap-2'
            role='group'
          >
            {cardForms.map((f, index) => renderCard(f, index, true))}
          </div>
        </section>
      )}

      {connected.fillIds.length === 0 ? (
        <div className='flex flex-1 items-center justify-center p-6 text-13 text-gray-10'>
          {t`Pick a form above to start filling it.`}
        </div>
      ) : (
        <>
          <div className='animate-in fade-in slide-in-from-bottom-2 flex shrink-0 items-center gap-1 border-b border-gray-3 bg-surface px-4 duration-500'>
            {showBack && (
              <IconButton
                ariaLabel={t`Change the form`}
                color='gray'
                icon='tabler:arrow-left'
                size='md'
                tooltip={t`Change the form`}
                variant='ghost'
                onClick={() => setChanging(true)}
              />
            )}
            <div className='min-w-0 flex-1'>
              <Tabs
                color='primary'
                listClassName='flex-nowrap overflow-x-auto'
                tabClassName='h-11'
                value={active}
                onChange={(v) => v && goTo(v)}
              >
                {connected.fillIds.map((id) => (
                  <Tab key={id} label={nameOf(id)} value={id} />
                ))}
              </Tabs>
            </div>
          </div>
          <div
            key={active}
            className={cn(
              'flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden',
              'animate-in fade-in duration-200',
            )}
          >
            {sameFormId(active, connected.firstFormId) ? (
              firstForm
            ) : activeExtra ? (
              <WorkflowFormRenderer
                currentActivityId={currentActivityId}
                formModel={activeExtra.model}
                formRules={activeExtra.rules}
                hasAttemptedSubmit={hasAttemptedSubmit}
                layout={activeExtra.layout}
                missingMandatoryFieldIds={activeMissing}
                panels={activeExtra.panels}
                submitAttempt={submitAttempt}
                onFieldChange={(fieldId, value) =>
                  connected.setFieldValue(activeExtra.formId, fieldId, value)
                }
              />
            ) : (
              <div className='flex flex-1 items-center justify-center p-6 text-13 text-gray-10'>
                {connected.isLoading
                  ? t`Loading the form...`
                  : t`This form couldn't be loaded. Check that it is still published.`}
              </div>
            )}
          </div>
          {connected.fillIds.length > 1 && (
            <div className='flex shrink-0 items-center justify-between gap-2 border-t border-gray-3 bg-surface px-4 py-2.5'>
              <Button
                color='gray'
                disabled={!prevId}
                icon='tabler:arrow-left'
                label={t`Back`}
                size='md'
                variant='outline'
                onClick={() => prevId && goTo(prevId)}
              />
              <span className='text-12 text-gray-10'>
                {t`Form ${stepNumber} of ${stepTotal}`}
              </span>
              <Button
                disabled={!nextId}
                label={t`Continue`}
                size='md'
                suffixIcon='tabler:arrow-right'
                onClick={() => nextId && goTo(nextId)}
              />
            </div>
          )}
        </>
      )}
    </div>
  )
}

export default MultiFormStartPanel
