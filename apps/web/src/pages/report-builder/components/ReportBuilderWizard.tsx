import { useLingui } from '@lingui/react/macro'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { useEffect, useMemo, useState } from 'react'
import type { SettingsWizardStep } from '@/pages/settings/components/SettingsWizardLayout'
import Button from '@/components/base/button/Button'
import showToast from '@/components/base/toast/showToast'
import { AnimateFadeIn } from '@/components/common/animations'
import useChatReportStore from '@/components/common/ask-ai/stores/useChatReportStore'
import { REPORT_BUILDER_GUIDES } from '@/constants/pageGuides'
import SettingsWizardLayout from '@/pages/settings/components/SettingsWizardLayout'
import type { Report, ReportStatus } from '../types'
import {
  usePublishReportBuilderReportMutation,
  useSaveReportAiMutation,
  useSaveReportBuilderReportMutation,
} from '../hooks/useReportBuilderApi'
import useReportBuilderDraftStore from '../stores/useReportBuilderDraftStore'
import { buildAgentConfigFromDraft } from '../utils/agentReport'
import DetailsStep from './steps/DetailsStep'
import FieldsStep from './steps/FieldsStep'
import FiltersStep from './steps/FiltersStep'
import ScheduleStep from './steps/ScheduleStep'
import SourceStep from './steps/SourceStep'

const STEP_IDS = ['source', 'details', 'fields', 'filters', 'schedule'] as const

interface Props {
  onBack: () => void
}

type StepId = (typeof STEP_IDS)[number]

const ReportBuilderWizard = ({ onBack }: Props) => {
  const { t } = useLingui()
  const navigate = useNavigate()
  const search = useSearch({ from: '/_app/settings' }) as { step?: string }

  const draft = useReportBuilderDraftStore((state) => state.draft)
  const resetDraft = useReportBuilderDraftStore((state) => state.resetDraft)
  const saveReportMutation = useSaveReportBuilderReportMutation()
  const saveAiReportMutation = useSaveReportAiMutation()
  const publishReportMutation = usePublishReportBuilderReportMutation()

  const isEditing = Boolean(draft.editingReportId)
  const rawStep = search.step as string
  const normalizedStep = rawStep === 'ask-ai' ? 'source' : (rawStep as StepId)
  const initialIndex = Math.max(0, STEP_IDS.indexOf(normalizedStep || 'source'))
  const [activeIndex, setActiveIndex] = useState(initialIndex)
  const [maxVisitedStep, setMaxVisitedStep] = useState(
    isEditing ? STEP_IDS.length - 1 : initialIndex,
  )
  const [isSaving, setIsSaving] = useState(false)
  const [hasAiPlanGenerated, setHasAiPlanGenerated] = useState(false)

  useEffect(() => {
    if (
      normalizedStep &&
      (STEP_IDS as readonly string[]).includes(normalizedStep)
    ) {
      const idx = STEP_IDS.indexOf(normalizedStep as StepId)
      if (idx !== -1 && idx !== activeIndex) {
        setActiveIndex(idx)
        setMaxVisitedStep((prev) => Math.max(prev, idx))
      }
    }
  }, [normalizedStep, activeIndex])

  const isNextHidden = false

  const stepDefinitions: Record<
    StepId,
    { description: string; label: string }
  > = useMemo(
    () => ({
      details: {
        description: t`Name, description & sharing`,
        label: t`Details`,
      },
      fields: { description: t`Choose columns`, label: t`Fields` },
      filters: { description: t`Narrow down rows`, label: t`Filters` },
      schedule: { description: t`Automated delivery`, label: t`Schedule` },
      source: {
        description: t`Choose data source`,
        label: t`Source`,
      },
    }),
    [t],
  )

  const steps: SettingsWizardStep[] = useMemo(() => {
    return STEP_IDS.map((stepId, index) => ({
      clickable: isEditing || index <= maxVisitedStep,
      description: stepDefinitions[stepId].description,
      disabled: isEditing ? false : index > maxVisitedStep,
      guide: REPORT_BUILDER_GUIDES[stepId],
      id: index,
      label: stepDefinitions[stepId].label,
    }))
  }, [stepDefinitions, isEditing, maxVisitedStep])

  const goToStep = (index: number) => {
    setActiveIndex(index)
    setMaxVisitedStep((prev) => Math.max(prev, index))
    void navigate({
      to: '/settings',
      search: (prev: { step?: string }) => ({ ...prev, step: STEP_IDS[index] }),
    })
  }

  const isNextDisabled = useMemo(() => {
    if (STEP_IDS[activeIndex] === 'source') {
      return !draft.sourceType || (!draft.sourceId && !draft.domain.trim())
    }
    if (STEP_IDS[activeIndex] === 'details') {
      return !draft.name.trim()
    }
    if (STEP_IDS[activeIndex] === 'fields') {
      return draft.fields.length === 0
    }
    if (STEP_IDS[activeIndex] === 'filters') {
      return draft.filters.length === 0
    }
    return false
  }, [
    activeIndex,
    draft.domain,
    draft.fields.length,
    draft.filters.length,
    draft.name,
    draft.sourceId,
    draft.sourceType,
  ])

  const buildReportFromDraft = (status: ReportStatus): Report => {
    const now = new Date().toISOString()
    return {
      createdAt: now,
      customFields: draft.customFields,
      description: draft.description,
      domain: draft.domain,
      fields: draft.fields,
      fieldSettings: draft.fieldSettings,
      filters: draft.filters,
      id: draft.editingReportId || '',
      modified: now,
      name: draft.name || t`Untitled Report`,
      owner: 'You',
      runs: 0,
      schedule: draft.schedule,
      scheduled: draft.scheduled,
      sharedGroups:
        draft.visibility === 'Selected Groups' ? draft.sharedGroups : [],
      sharedUsers:
        draft.visibility === 'Selected Users' ? draft.sharedUsers : [],
      ...(draft.sourceType === 'Workflow' && draft.sourceFormId
        ? { sourceFormId: draft.sourceFormId }
        : {}),
      sourceId: draft.sourceId,
      sourceType: draft.sourceType,
      status,
      visibility: draft.visibility,
    }
  }

  // Back to the Report Builder list (not /reports), dropping `?step=` so the
  // next new report starts on the first step.
  const exitToList = () => {
    void navigate({
      to: '/settings',
      search: (prev: { step?: string }) => ({ ...prev, step: undefined }),
    })
    onBack()
  }

  const persistAndExit = async (status: ReportStatus) => {
    setIsSaving(true)

    try {
      if (draft.agent) {
        // AI reports are only previewed while building; save stores exactly
        // what was previewed plus the edits (columns, labels, filters,
        // highlights). A previewed report has no id yet and is created here.
        await saveAiReportMutation.mutateAsync({
          agent: buildAgentConfigFromDraft(draft.agent, draft),
          description: draft.description,
          name: draft.name || t`Untitled Report`,
          prompt: draft.aiPrompt,
          sharedGroups:
            draft.visibility === 'Selected Groups' ? draft.sharedGroups : [],
          sharedUsers:
            draft.visibility === 'Selected Users' ? draft.sharedUsers : [],
          status,
          visibility: draft.visibility,
        })
      } else {
        const saved = await saveReportMutation.mutateAsync(
          buildReportFromDraft(status),
        )
        if (status === 'Published') {
          await publishReportMutation.mutateAsync(saved.id)
        }
      }
      resetDraft()
      showToast({
        message:
          status === 'Published'
            ? t`Report published`
            : t`Report saved as draft`,
        variant: 'success',
      })
      exitToList()
      return true
    } catch (error) {
      showToast({
        message:
          error instanceof Error ? error.message : t`Failed to save report`,
        variant: 'error',
      })
      return false
    } finally {
      setIsSaving(false)
    }
  }

  // Ask AI asked to save (publish or draft): save here, then tell the chat.
  const chatSaveRequest = useChatReportStore((state) => state.saveRequest)
  useEffect(() => {
    if (!chatSaveRequest || isSaving) return
    const chat = useChatReportStore.getState()
    chat.clearSave()
    const saved = { name: draft.name, status: chatSaveRequest }
    void persistAndExit(chatSaveRequest).then((ok) => {
      const current = useChatReportStore.getState()
      if (ok) current.setActive(false)
      current.emit(
        ok ? 'report_saved' : 'report_save_failed',
        ok ? saved : undefined,
      )
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatSaveRequest])

  const handleCancel = () => {
    resetDraft()
    exitToList()
  }

  const renderStep = () => {
    let content: React.ReactNode = null
    switch (STEP_IDS[activeIndex]) {
      case 'source':
        content = (
          <SourceStep
            onPlanGenerated={setHasAiPlanGenerated}
            onProceedManual={() => goToStep(1)}
          />
        )
        break
      case 'details':
        content = <DetailsStep />
        break
      case 'fields':
        content = <FieldsStep />
        break
      case 'filters':
        content = <FiltersStep />
        break
      case 'schedule':
        content = <ScheduleStep />
        break
      default:
        content = null
    }

    return (
      <AnimateFadeIn
        className='flex flex-col gap-6 md:gap-7'
        key={STEP_IDS[activeIndex]}
      >
        {content}
      </AnimateFadeIn>
    )
  }

  return (
    <SettingsWizardLayout
      activeStep={activeIndex}
      headerDescription={t`Build a custom report from any of your organization's data domains.`}
      headerTitle={draft.editingReportId ? t`Edit Report` : t`Report Builder`}
      isNextDisabled={isNextDisabled}
      isNextHidden={isNextHidden}
      isSaving={isSaving}
      moduleTitle={t`Reports`}
      saveLabel={t`Save & Publish`}
      skipLabel={t`Skip for now`}
      steps={steps}
      // The Fields step lays out two column lists side by side plus inline
      // highlight-rule editors, so it gets more room than the other steps.
      contentClassName={
        STEP_IDS[activeIndex] === 'fields' ? 'max-w-7xl' : undefined
      }
      setupTitle={t`Report Builder`}
      onBack={() => goToStep(Math.max(0, activeIndex - 1))}
      onBackToSettings={handleCancel}
      onCancel={handleCancel}
      onNext={() => goToStep(Math.min(steps.length - 1, activeIndex + 1))}
      onSave={() => void persistAndExit('Published')}
      onSkip={
        STEP_IDS[activeIndex] === 'filters' && draft.filters.length === 0
          ? () => goToStep(activeIndex + 1)
          : undefined
      }
      onStepChange={goToStep}
    >
      {renderStep()}
    </SettingsWizardLayout>
  )
}

ReportBuilderWizard.displayName = 'ReportBuilderWizard'
export default ReportBuilderWizard
