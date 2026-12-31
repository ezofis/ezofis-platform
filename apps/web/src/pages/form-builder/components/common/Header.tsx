import { notifications } from '@mantine/notifications'
import { useNavigate, useParams } from '@tanstack/react-router'
import { useEffect, useRef, useState } from 'react'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import InputSegmentedControl from '@/components/base/inputs/InputSegmentedControl'
import AiBrandIcon from '@/components/common/AiBrandIcon'
import useAskAIStore from '@/components/common/ask-ai/stores/useAskAIStore'
import LeaveGuardDialog from '@/components/common/LeaveGuardDialog'
import {
  canUseOldUi,
  useBuilderUiStore,
} from '@/pages/form-builder/store/builderUiStore'
import {
  cleanFormPayload,
  clearFormBaseline,
  getDefaultFormName,
  hasUnsavedFormChanges,
  setFormBaseline,
  useFormStore,
} from '@/pages/form-builder/store/formStore'
import { getSettingsReturnPath } from '@/pages/settings/helpers/settingsNavigation'
import useTemplateStudioStore, {
  editorLocation,
} from '@/pages/staff/templates/useTemplateStudioStore'
import {
  readFormRoundTrip,
  saveFormRoundTrip,
} from '@/pages/workflows/utils/formRoundTrip'
import useLeaveGuardStore, { useLeaveGuard } from '@/stores/useLeaveGuardStore'
import cn from '@/utils/cn'

const Header = () => {
  const {
    description,
    name,
    publishStatus,
    saveForm,
    setIsPreviewOpen,
    setName,
    setSelectionType,
  } = useFormStore()

  const { formId } = useParams({ strict: false }) as { formId?: string }
  const navigate = useNavigate()
  const [isSaving, setIsSaving] = useState(false)
  // The Old UI / New UI switch is for the team only (see OLD_UI_FLAG).
  const [showUiSwitch] = useState(canUseOldUi)
  const isGoingBackRef = useRef(false)
  // Staff console › Templates: the builder is open to make a template, so Save hands the design back instead of saving a form.
  const templateDraft = useTemplateStudioStore((s) => s.draft)
  const makingTemplate = templateDraft?.module === 'forms'

  const navigateBack = () => {
    if (isGoingBackRef.current) return
    isGoingBackRef.current = true
    const draft = useTemplateStudioStore.getState().draft
    const trip = readFormRoundTrip()
    if (draft?.module === 'forms') navigate(editorLocation(draft) as never)
    else if (trip) {
      // Opened from workflow settings: go back there.
      saveFormRoundTrip({ ...trip, returning: true })
      void navigate({
        params: { workflowId: trip.workflowId },
        to: '/workflow-builder/$workflowId',
      })
    } else {
      navigate({
        to: getSettingsReturnPath('form-configuration') ?? '/forms',
      })
    }
    globalThis.setTimeout(() => {
      isGoingBackRef.current = false
    }, 1000)
  }

  const isNewForm = !formId || formId === 'new'

  // "Nothing changed" is the form as it was once the page has settled (the builder may tidy the loaded form on mount), or as last saved.
  useEffect(() => {
    clearFormBaseline()
    const timer = globalThis.setTimeout(() => {
      const { panels } = useFormStore.getState()
      const hasFields = panels.some((panel) => panel.fields.length > 0)
      // A new form that arrived filled in (AI builder, template) is not saved anywhere yet.
      setFormBaseline({ changed: isNewForm && hasFields })
    }, 600)
    return () => {
      globalThis.clearTimeout(timer)
      clearFormBaseline()
    }
  }, [formId, isNewForm])

  // Back (and any guarded navigation) asks only when something changed since the form was opened or last saved. Save keeps the form's
  // status (a published form stays published) and then goes on.
  useLeaveGuard(true, {
    discard: () => {
      clearFormBaseline()
      useFormStore.getState().resetForm()
    },
    isNew: () => isNewForm,
    save: async () => {
      const { publishStatus: status } = useFormStore.getState()
      const { success } = await saveForm(status, formId)
      return success
    },
    getChangeCount: () => (hasUnsavedFormChanges() ? 1 : 0),
    getItemName: () => useFormStore.getState().name || undefined,
  })

  const handleBack = () => {
    useLeaveGuardStore.getState().requestLeave(navigateBack)
  }

  const handleSaveTemplate = () => {
    if (!templateDraft) return
    const state = useFormStore.getState()
    if (!state.panels.some((p) => p.fields.length > 0)) {
      notifications.show({
        color: 'orange',
        message: 'Add at least one field to your form first.',
        title: 'Empty Form',
      })
      return
    }
    useTemplateStudioStore.getState().setPending({
      json: cleanFormPayload(state),
      sourceId: 'form-builder',
    })
    clearFormBaseline()
    state.resetForm()
    void navigate(editorLocation(templateDraft) as never)
  }

  const handleQuickSave = async () => {
    setIsSaving(true)
    try {
      const { createdFormId, success } = await saveForm(publishStatus, formId)
      const trip = readFormRoundTrip()
      const savedId = createdFormId || formId
      if (trip && success && publishStatus === 'PUBLISHED' && savedId) {
        // Came from workflow settings: go back with the new form selected.
        saveFormRoundTrip({ ...trip, formId: savedId, returning: true })
        void navigate({
          params: { workflowId: trip.workflowId },
          to: '/workflow-builder/$workflowId',
        })
      } else if (createdFormId) {
        navigate({
          params: { formId: createdFormId },
          to: '/form-builder/$formId',
        })
      }
    } finally {
      setIsSaving(false)
    }
  }

  return (
    <header className='relative z-10 flex h-16 shrink-0 items-center justify-between border-b border-gray-3 bg-gradient-to-r from-gray-1 via-surface to-gray-2 px-4 font-inter shadow-xs'>
      {/* Left: Navigation & Metadata */}
      <div className='flex min-w-0 items-center gap-3'>
        <IconButton
          color='gray'
          icon='lucide:arrow-left'
          size='sm'
          variant='ghost'
          onClick={handleBack}
        />

        <div className='flex min-w-0 flex-col justify-center'>
          <div className='flex items-center gap-2'>
            {/* Name Input Styled as H1 */}
            <div className='inline-grid w-max max-w-full shrink-0 items-center'>
              <span className='pointer-events-none invisible col-start-1 row-start-1 px-1 py-0.5 text-15/5 font-semibold whitespace-pre'>
                {name || 'Untitled Form'}
              </span>
              <input
                className='col-start-1 row-start-1 w-full min-w-0 cursor-text rounded-md border border-transparent bg-transparent px-1 py-0.5 text-15/5 font-semibold text-gray-13 transition-all placeholder:text-gray-5 hover:bg-gray-1 focus:border-gray-2 focus:bg-surface focus:shadow-sm focus:outline-none'
                placeholder='Untitled Form'
                style={{ fieldSizing: 'content' } as React.CSSProperties}
                type='text'
                value={name}
                onBlur={() => {
                  if (!name.trim()) setName(getDefaultFormName())
                }}
                onChange={(e) => setName(e.target.value)}
                onFocus={(e) => e.target.select()}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.blur()
                }}
              />
            </div>

            <span
              className={cn(
                'shrink-0 rounded-full border px-2.5 py-0.5 text-[10px] font-bold tracking-wider uppercase shadow-2xs',
                publishStatus === 'PUBLISHED'
                  ? 'border-green-4 bg-green-3 text-green-11'
                  : 'border-gray-4 bg-gray-2 text-gray-11',
              )}
            >
              {publishStatus === 'PUBLISHED' ? 'Published' : 'Draft'}
            </span>
          </div>

          {description && (
            <span className='max-w-[400px] truncate px-1 text-xs text-gray-10'>
              {description}
            </span>
          )}
        </div>
      </div>

      {/* Right: Controls */}
      <div className='flex items-center gap-2'>
        {showUiSwitch && <BuilderUiSwitch />}

        <IconButton
          className='cursor-pointer'
          color='gray'
          icon='lucide:settings'
          size='sm'
          variant='ghost'
          onClick={() => {
            useAskAIStore.getState().close()
            const current = useFormStore.getState().isSidebarOpen
            useFormStore.getState().setSidebarOpen(!current)
            if (!current) setSelectionType('general')
          }}
        />

        <div className='mx-1 h-6 w-px bg-gray-3' />

        <Button
          className='flex cursor-pointer items-center gap-1.5 border border-purple-4/60 bg-purple-3/80 font-medium text-purple-11 shadow-2xs transition-all hover:border-purple-5 hover:bg-purple-4'
          color='primary'
          size='sm'
          variant='subtle'
          onClick={() => {
            useFormStore.getState().setSidebarOpen(false)
            useFormStore.getState().setShareOpen(false)
            const { close, isOpen, open } = useAskAIStore.getState()
            if (isOpen) close()
            else open()
          }}
        >
          <AiBrandIcon className='size-4' variant='outline-purple' />
          <span className='font-semibold'>Ask AI</span>
        </Button>

        {!isNewForm && (
          <Button
            className='cursor-pointer font-medium'
            color='gray'
            icon='lucide:share-2'
            label='Share'
            size='sm'
            variant='ghost'
            onClick={() => {
              const { isShareOpen, setShareOpen } = useFormStore.getState()
              const isShown = isShareOpen && !useAskAIStore.getState().isOpen
              useAskAIStore.getState().close()
              setShareOpen(!isShown)
            }}
          />
        )}

        <Button
          className='cursor-pointer font-medium'
          color='gray'
          icon='lucide:eye'
          label='Preview'
          size='sm'
          variant='ghost'
          onClick={() => setIsPreviewOpen(true)}
        />

        <Button
          className='cursor-pointer font-medium'
          color='gray'
          label={makingTemplate ? 'Save template' : 'Save'}
          loading={isSaving}
          size='sm'
          variant={makingTemplate ? 'solid' : 'outline'}
          icon={
            makingTemplate ? 'lucide:layout-template' : 'lucide:check-circle'
          }
          onClick={makingTemplate ? handleSaveTemplate : handleQuickSave}
        />
      </div>
      <LeaveGuardDialog />
    </header>
  )
}

export default Header

const BUILDER_UI_OPTIONS = [
  { id: 'classic', name: 'Old UI' },
  { id: 'new', name: 'New UI' },
]

/** Team only: flip between the old and the new field settings UI to compare them. */
function BuilderUiSwitch() {
  const ui = useBuilderUiStore((state) => state.ui)
  const setUi = useBuilderUiStore((state) => state.setUi)
  return (
    <InputSegmentedControl
      className='w-44'
      options={BUILDER_UI_OPTIONS}
      variant='compact'
      value={
        BUILDER_UI_OPTIONS.find((o) => o.id === ui) ?? BUILDER_UI_OPTIONS[1]
      }
      onChange={(o) => setUi(o.id === 'classic' ? 'classic' : 'new')}
    />
  )
}
