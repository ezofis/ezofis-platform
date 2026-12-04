import type { ReactNode } from 'react'
import { useLingui } from '@lingui/react/macro'
import { useMemo } from 'react'
import Icon from '@/components/base/icon/Icon'
import Tab from '@/components/base/tabs/Tab'
import Tabs from '@/components/base/tabs/Tabs'
import {
  effectiveMaxPick,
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
  onActiveFormChange: (formId: string) => void
}

/**
 * New request on a multi-form workflow: the requester picks the optional forms that apply
 * (when the workflow asks), then fills each form in its own tab.
 */
// Cards enter one after another.
const STAGGER = ['delay-0', 'delay-75', 'delay-150', 'delay-200', 'delay-300']

const MultiFormStartPanel = ({
  activeFormId,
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

  const nameOf = (formId: string) => connected.names[formId] || t`Form`
  const active =
    connected.fillIds.find((id) => sameFormId(id, activeFormId)) ??
    connected.fillIds[0] ??
    ''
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

  const pickedCount = settings.forms.filter(
    (f) =>
      !f.required && connected.picked.some((id) => sameFormId(id, f.formId)),
  ).length
  // At the limit, the other optional cards rest dimmed instead of failing on submit.
  const atLimit = !single && max !== null && pickedCount >= max

  const pickHint = single
    ? t`Pick the one that applies to you. Required forms are always included.`
    : max === null
      ? t`Pick the ones that apply to you. Required forms are always included.`
      : max === 1
        ? t`Pick up to 1 form. Required forms are always included.`
        : t`Pick up to ${max} forms. Required forms are always included.`

  return (
    <div className='flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden'>
      {picks && (
        <section className='animate-in fade-in slide-in-from-top-2 flex shrink-0 flex-col gap-4 border-b border-gray-3 bg-surface px-6 pt-5 pb-5 duration-300'>
          <div className='flex flex-col gap-1'>
            <div className='flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5'>
              <h2 className='text-16 leading-6 font-semibold text-gray-12'>
                {settings.question.trim() ||
                  t`Which forms do you want to fill?`}
              </h2>
              {!single && max !== null && (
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
              )}
            </div>
            <p className='text-13 leading-5 text-gray-10'>{pickHint}</p>
          </div>

          <div
            className='grid grid-cols-[repeat(auto-fit,minmax(min(100%,17rem),1fr))] gap-3'
            role={single ? 'radiogroup' : 'group'}
          >
            {settings.forms.map((f, index) => {
              const checked = connected.isFilled(f.formId)
              const locked = f.required
              const blocked = !locked && !checked && atLimit
              const description = connected.descriptions[f.formId]
              return (
                <button
                  aria-checked={locked || checked}
                  aria-disabled={locked || blocked}
                  key={f.formId}
                  role={single ? 'radio' : 'checkbox'}
                  type='button'
                  className={cn(
                    'group animate-in fade-in slide-in-from-bottom-2 fill-mode-both relative flex min-h-18 min-w-0 items-center gap-3.5 rounded-xl border px-4 py-3.5 text-left duration-300 outline-none',
                    'transition-[border-color,background-color,box-shadow,transform,opacity] focus-visible:ring-2 focus-visible:ring-primary-5 focus-visible:ring-offset-1',
                    STAGGER[Math.min(index, STAGGER.length - 1)],
                    locked
                      ? 'cursor-default border-primary-7 bg-primary-1 shadow-sm ring-1 ring-primary-7'
                      : checked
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
                    if (locked || blocked) return
                    connected.togglePick(f.formId)
                    // A newly picked form opens in its tab; unpicking falls back to the first tab.
                    if (!checked) onActiveFormChange(f.formId)
                  }}
                >
                  <span
                    className={cn(
                      'flex size-10 shrink-0 items-center justify-center rounded-lg transition-colors duration-200',
                      locked || checked
                        ? 'bg-primary-9 text-white'
                        : 'bg-gray-2 text-gray-10 group-hover:bg-primary-2 group-hover:text-primary-11',
                    )}
                  >
                    <Icon className='size-5' name='lucide:file-text' />
                  </span>
                  <span className='flex min-w-0 flex-1 flex-col gap-0.5'>
                    <span
                      className='line-clamp-2 text-14 leading-5 font-medium break-words text-gray-12'
                      title={nameOf(f.formId)}
                    >
                      {nameOf(f.formId)}
                      {locked && (
                        <span
                          aria-label={t`Required`}
                          className='ml-0.5 text-red-9'
                          title={t`Required: always included`}
                        >
                          *
                        </span>
                      )}
                    </span>
                    <span className='line-clamp-2 text-12 leading-4 text-gray-10'>
                      {description ||
                        (locked
                          ? t`Every requester fills this form.`
                          : t`Pick this form if it applies to you.`)}
                    </span>
                  </span>
                  {
                    <span
                      className={cn(
                        'flex size-5 shrink-0 items-center justify-center border transition-all duration-200',
                        single ? 'rounded-full' : 'rounded-md',
                        locked || checked
                          ? 'scale-100 border-primary-9 bg-primary-9 text-white'
                          : 'border-gray-6 bg-surface group-hover:border-primary-7',
                      )}
                    >
                      {(locked || checked) &&
                        (single ? (
                          <span className='animate-in zoom-in-50 size-2 rounded-full bg-white duration-200' />
                        ) : (
                          <Icon
                            className='animate-in zoom-in-50 size-3.5 duration-200'
                            name='lucide:check'
                          />
                        ))}
                    </span>
                  }
                </button>
              )
            })}
          </div>
        </section>
      )}

      {connected.fillIds.length === 0 ? (
        <div className='flex flex-1 items-center justify-center p-6 text-13 text-gray-10'>
          {t`Pick a form above to start filling it.`}
        </div>
      ) : (
        <>
          <div className='shrink-0 border-b border-gray-3 bg-surface px-4'>
            <Tabs
              color='primary'
              listClassName='flex-nowrap overflow-x-auto'
              tabClassName='h-11'
              value={active}
              onChange={(v) => v && onActiveFormChange(v)}
            >
              {connected.fillIds.map((id) => (
                <Tab key={id} label={nameOf(id)} value={id} />
              ))}
            </Tabs>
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
        </>
      )}
    </div>
  )
}

export default MultiFormStartPanel
