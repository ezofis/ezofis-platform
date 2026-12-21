import type { I18n, MessageDescriptor } from '@lingui/core'
import { useLingui } from '@lingui/react/macro'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { PageGuide } from '@/constants/pageGuides'
import Button from '@/components/base/button/Button'
import HelpHint from '@/components/base/HelpHint'
import Stepper from '@/components/base/Stepper'
import { resolveHelpVideoUrl } from '@/constants/helpVideos'
import useLeaveGuardStore, { useLeaveGuard } from '@/stores/useLeaveGuardStore'
import cn from '@/utils/cn'
import useSettingsTopbar from '../hooks/useSettingsTopbar'

export type SettingsWizardStep = {
  clickable?: boolean
  description?: string
  disabled?: boolean
  /** Heading + explanation for the page-guide banner on this step. */
  guide?: PageGuide
  icon?: string
  id: number
  label: string
  videoUrl?: string
}

type Translatable = string | MessageDescriptor

const serialize = (value: unknown) => {
  try {
    return JSON.stringify(value) ?? ''
  } catch {
    return ''
  }
}

/**
 * True when `value` differs from what it was once the page settled (`ready`, then no change for a moment, so loading and
 * normalising the record do not count as edits).
 */
const useUnsavedChanges = (
  value: unknown,
  ready: boolean,
  enabled: boolean,
) => {
  const current = enabled ? serialize(value) : ''
  const [baseline, setBaseline] = useState<null | string>(null)
  useEffect(() => {
    if (!enabled || !ready || baseline !== null) return
    const timer = window.setTimeout(() => setBaseline(current), 500)
    return () => window.clearTimeout(timer)
  }, [baseline, current, enabled, ready])
  return enabled && baseline !== null && current !== baseline
}

const resolveText = (
  value: Translatable | undefined,
  i18n: I18n,
): string | undefined => {
  if (value == null) return undefined
  if (typeof value === 'string') return value
  return i18n._(value)
}

export type SettingsWizardLayoutProps = {
  activeStep: number
  children: React.ReactNode
  className?: string
  contentClassName?: string
  /** Name of the item being created/edited (e.g. the folder name, a user's email), shown as the last breadcrumb in place of "Create …" / "Edit …". */
  entityName?: string
  headerAction?: React.ReactNode
  headerDescription?: Translatable
  headerTitle: Translatable
  /** Read-only steps (nothing to continue or save): no footer buttons. */
  hideFooter?: boolean
  /** No page-guide banner above the step (the stepper already says what each step is for). */
  hideGuide?: boolean
  /** No title block above the stepper (the top bar already names the page). */
  hideHeader?: boolean
  isBackDisabled?: boolean
  isLoading?: boolean
  /** Creating (never saved) rather than editing: the leave question's wording. */
  isNewItem?: boolean
  isNextDisabled?: boolean
  isNextHidden?: boolean
  isSaving?: boolean
  /** The page around the wizard owns the top bar breadcrumb: the wizard neither sets nor clears it. */
  keepBreadcrumb?: boolean
  moduleTitle?: Translatable
  nextLabel?: string
  saveLabel?: string
  setupTitle?: Translatable
  skipLabel?: string
  /** Opened with something not saved yet (e.g. made by a chat): leaving asks even before an edit. */
  startsUnsaved?: boolean
  steps: SettingsWizardStep[]
  /** The record being edited (form values). When given, leaving with changes asks to save or leave. */
  unsavedValue?: unknown
  /** The record has loaded (edit mode): changes count from here. Default true. */
  unsavedValueReady?: boolean
  onBack?: () => void
  onBackToSettings?: () => void
  onCancel?: () => void
  onNext?: () => void
  onSave?: () => void
  onSkip?: () => void
  onStepChange: (step: number) => void
}

export default function SettingsWizardLayout({
  activeStep,
  children,
  className,
  contentClassName,
  entityName,
  headerAction,
  headerDescription,
  headerTitle,
  hideFooter = false,
  hideGuide = false,
  hideHeader = false,
  isBackDisabled = false,
  isLoading = false,
  isNewItem = false,
  isNextDisabled = false,
  isNextHidden = false,
  isSaving = false,
  keepBreadcrumb,
  moduleTitle,
  nextLabel,
  saveLabel,
  skipLabel,
  startsUnsaved = false,
  steps,
  unsavedValue,
  unsavedValueReady = true,
  setupTitle,
  onBack,
  onBackToSettings,
  onCancel,
  onNext,
  onSave,
  onSkip,
  onStepChange,
}: SettingsWizardLayoutProps) {
  const { i18n, t } = useLingui()
  const resolvedNextLabel = nextLabel ?? t`Continue`
  const resolvedSaveLabel = saveLabel ?? t`Save`
  const resolvedHeaderTitle = resolveText(headerTitle, i18n)
  const resolvedHeaderDescription = resolveText(headerDescription, i18n)
  const resolvedModuleTitle = resolveText(moduleTitle, i18n)
  const resolvedSetupTitle = resolveText(setupTitle, i18n)
  const trimmedEntityName = entityName?.trim() || undefined
  const isLastStep = activeStep === steps.length - 1
  const scrollContainerRef = useRef<HTMLDivElement>(null)
  // Settings pages show where you are in the breadcrumb, so the page title block is not repeated.
  const showHeader = !resolvedModuleTitle && !hideHeader

  // Unsaved changes: the sidebar, the breadcrumb and closing the tab ask to save or leave.
  const trackChanges = unsavedValue !== undefined
  const hasEdits = useUnsavedChanges(
    unsavedValue,
    unsavedValueReady,
    trackChanges,
  )
  const isDirty = startsUnsaved || hasEdits
  const latest = useRef({ isDirty, isNewItem, trimmedEntityName, onSave })
  latest.current = { isDirty, isNewItem, trimmedEntityName, onSave }
  // "Save and leave": runs the page's own Save and waits for it. The page closes itself when it saved (this layout unmounts):
  // that is a success, and the dialog then goes where the person was heading. Save stopped by a missing field (it never
  // starts) or a failed save (it ends with the page still open): the dialog closes and the person stays to fix it.
  const pendingSave = useRef<null | ((saved: boolean) => void)>(null)
  const saveStarted = useRef(false)
  const finishSave = (saved: boolean) => {
    const resolve = pendingSave.current
    pendingSave.current = null
    saveStarted.current = false
    if (!resolve) return
    if (!saved) {
      useLeaveGuardStore.getState().cancel()
      resolve(false)
      return
    }
    // Saved: the page is closing, which also drops the guard and the waiting navigation, so take it first and run it here.
    const proceed = useLeaveGuardStore.getState().pending
    useLeaveGuardStore.setState({ pending: null })
    resolve(true)
    if (proceed) queueMicrotask(proceed)
  }
  useEffect(() => {
    if (!pendingSave.current) return
    if (isSaving) saveStarted.current = true
    else if (saveStarted.current) finishSave(false)
  }, [isSaving])
  useEffect(() => () => finishSave(true), [])
  useLeaveGuard(trackChanges, {
    isNew: () => latest.current.isNewItem,
    save: () =>
      new Promise<boolean>((resolve) => {
        pendingSave.current = resolve
        saveStarted.current = false
        latest.current.onSave?.()
        // Save did not start (a required field is missing: the page shows which and opens that step).
        window.setTimeout(() => {
          if (pendingSave.current === resolve && !saveStarted.current)
            finishSave(false)
        }, 700)
      }),
    getChangeCount: () => (latest.current.isDirty ? 1 : 0),
    getItemName: () =>
      latest.current.trimmedEntityName || resolvedSetupTitle || undefined,
  })
  const breadcrumbConfig = useMemo(() => {
    if (!resolvedModuleTitle) return { items: [] }

    // Last crumb: the name being created / edited, else "Create …" / "Edit …".
    const lastLabel = trimmedEntityName || resolvedSetupTitle
    const items = [
      { key: 'settings', label: t`Settings` },
      lastLabel
        ? { key: 'module', label: resolvedModuleTitle }
        : { label: resolvedModuleTitle },
    ]
    if (lastLabel) {
      items.push({ label: lastLabel })
    }

    const requestLeave = (proceed: () => void) =>
      useLeaveGuardStore.getState().requestLeave(proceed)

    return {
      items,
      onNavigate: (key: string) => {
        if (key === 'settings') {
          requestLeave(() => {
            if (onBackToSettings) {
              onBackToSettings()
            } else {
              onCancel?.()
            }
          })
        } else if (key === 'module') {
          requestLeave(() => onCancel?.())
        }
      },
    }
  }, [
    resolvedModuleTitle,
    resolvedSetupTitle,
    trimmedEntityName,
    onCancel,
    onBackToSettings,
    t,
  ])

  useSettingsTopbar(breadcrumbConfig, !keepBreadcrumb)

  useEffect(() => {
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTo({
        behavior: 'smooth',
        top: 0,
      })
    }
  }, [activeStep])

  const formattedSteps = useMemo(() => {
    return steps.map((s, idx) => ({
      ...s,
      clickable: s.clickable !== undefined ? s.clickable : idx <= activeStep,
      disabled: s.disabled !== undefined ? s.disabled : idx > activeStep,
    }))
  }, [steps, activeStep, i18n.locale])

  // Page-guide banner: the step's own guide copy, else its label and short
  // description so a step without a guide still gets a meaningful banner.
  const currentStep = steps[activeStep]
  const activeGuide = currentStep?.guide
    ? {
        description: i18n._(currentStep.guide.description),
        title: i18n._(currentStep.guide.title),
      }
    : currentStep?.description
      ? { description: currentStep.description, title: currentStep.label }
      : null

  return (
    <div
      className={cn(
        'flex min-h-0 w-full flex-1 flex-col overflow-hidden',
        className,
      )}
    >
      {/* Top Header (pages without a breadcrumb only) */}
      {showHeader ? (
        <div
          className='mb-4 border-b border-gray-3 px-4 py-4'
          key={i18n.locale}
        >
          <div className='flex min-w-0 items-start justify-between gap-4'>
            <div className='flex min-w-0 flex-col gap-1'>
              <h2 className='truncate text-18/6 font-semibold tracking-tight text-gray-13'>
                {resolvedHeaderTitle}
              </h2>
              {resolvedHeaderDescription ? (
                <p className='truncate text-13/5 text-gray-11'>
                  {resolvedHeaderDescription}
                </p>
              ) : null}
            </div>
            {headerAction ? (
              <div className='flex shrink-0 items-center pt-0.5'>
                {headerAction}
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* Main Grid */}
      <div className='grid min-h-0 flex-1 grid-cols-1 gap-0 xl:grid-cols-[290px_1fr]'>
        {/* Sidebar Stepper */}
        <aside
          className={cn(
            'hidden h-full border-r border-gray-3 bg-gray-1/30 px-3.5 pb-3 xl:block',
            // Without the title block, leave room under the breadcrumb bar.
            showHeader ? 'pt-3' : 'pt-7',
          )}
        >
          <Stepper
            active={activeStep}
            orientation='vertical'
            steps={formattedSteps}
            setActive={(stepIdx) => onStepChange(stepIdx as number)}
          />
        </aside>

        {/* Content Area */}
        <div
          className='col-span-1 h-full w-full overflow-y-auto'
          ref={scrollContainerRef}
        >
          <div
            className={cn(
              'mx-auto w-full max-w-3xl px-6 pb-12 md:px-8 lg:px-10',
              contentClassName,
            )}
          >
            <div
              className={cn(
                'flex min-h-full w-full flex-col gap-6 pb-6 md:gap-7 md:pb-8',
                showHeader ? 'pt-3' : 'pt-7',
              )}
            >
              {activeGuide && !hideGuide ? (
                <HelpHint
                  className='-mb-6 md:-mb-7'
                  description={activeGuide.description}
                  key={activeStep}
                  placement='step'
                  resolveVideoUrl={resolveHelpVideoUrl}
                  title={activeGuide.title}
                  videoUrl={steps[activeStep]?.videoUrl}
                />
              ) : null}
              <div className='flex flex-col gap-6 md:gap-7'>{children}</div>

              {/* Footer Navigation */}
              <div
                className={cn(
                  'mt-2 flex flex-wrap items-center gap-3 border-t border-gray-3 pt-6',
                  activeStep === 0 ? 'justify-end' : 'justify-between',
                  hideFooter && 'hidden',
                )}
              >
                {activeStep > 0 ? (
                  <Button
                    color='gray'
                    disabled={isBackDisabled || isLoading || isSaving}
                    icon='lucide:arrow-left'
                    label={t`Back`}
                    variant='outline'
                    onClick={onBack}
                  />
                ) : null}

                <div className='flex items-center gap-3'>
                  {/* Without the header, its action (e.g. Save as draft) sits next to the main button. */}
                  {!showHeader && headerAction ? headerAction : null}
                  {onSkip && !isLastStep ? (
                    <Button
                      color='gray'
                      disabled={isLoading || isSaving}
                      label={skipLabel ?? t`Skip for now`}
                      variant='ghost'
                      onClick={onSkip}
                    />
                  ) : null}

                  {!isNextHidden &&
                    (isLastStep ? (
                      <Button
                        disabled={isNextDisabled || isSaving || isLoading}
                        label={isSaving ? t`Saving...` : resolvedSaveLabel}
                        loading={isSaving}
                        suffixIcon='tabler:arrow-right'
                        onClick={onSave}
                      />
                    ) : (
                      <Button
                        disabled={isNextDisabled || isLoading || isSaving}
                        label={resolvedNextLabel}
                        suffixIcon='tabler:arrow-right'
                        onClick={onNext}
                      />
                    ))}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
