import { useNavigate, useParams } from '@tanstack/react-router'
import { useEffect } from 'react'
import useAskAIStore from '@/components/common/ask-ai/stores/useAskAIStore'
import { useBuilderUiStore } from '@/pages/form-builder/store/builderUiStore'
import { useFormStore } from '@/pages/form-builder/store/formStore'
import useLeaveGuardStore from '@/stores/useLeaveGuardStore'
import cn from '@/utils/cn'
import FormAIPanel from '../common/FormAIPanel'
import FormSharePanel, { isShareFileField } from '../common/FormSharePanel'
import Form from './components/form/Form'
import PublishSidebar from './components/form/PublishSidebar'
import LeftSidebar from './components/left-sidebar/LeftSidebar'
import FieldSettings from './components/settings/FieldSettings'

const Build = () => {
  const isPublishOpen = useFormStore((state) => state.isPublishOpen)
  const isSidebarOpen = useFormStore((state) => state.isSidebarOpen)
  const panels = useFormStore((state) => state.panels)
  const addPanel = useFormStore((state) => state.addPanel)
  const isAskAIOpen = useAskAIStore((state) => state.isOpen)
  const isNewUi = useBuilderUiStore((state) => state.ui === 'new')

  const navigate = useNavigate()
  const { formId } = useParams({ strict: false }) as { formId?: string }
  const name = useFormStore((state) => state.name)
  const isPublished = useFormStore(
    (state) => state.publishStatus === 'PUBLISHED',
  )
  const hasFileFields = panels.some((panel) =>
    panel.fields.some(isShareFileField),
  )
  const isSavedForm = Boolean(formId) && formId !== 'new'
  const isShareOpen = useFormStore((state) => state.isShareOpen) && isSavedForm

  useEffect(() => {
    useFormStore.getState().setSidebarOpen(false)
    if (panels.length === 0) {
      addPanel()
    }
  }, [panels.length, addPanel])

  return (
    <div className='flex h-full w-full overflow-hidden bg-surface'>
      <LeftSidebar />
      <div className='flex-1 overflow-auto bg-surface-secondary px-4 pt-14 pb-12 shadow-inner'>
        <div className='animate-in fade-in slide-in-from-left-4 mx-auto w-full max-w-[1200px] duration-500'>
          <Form />
        </div>
      </div>

      {(isSidebarOpen || isPublishOpen || isAskAIOpen || isShareOpen) && (
        <div
          className={cn(
            'animate-in slide-in-from-right relative z-20 h-full shrink-0 border-l border-gray-2 bg-surface shadow-xl duration-300',
            // The new UI panels are wider; Publish keeps main's widths.
            isNewUi && !isPublishOpen
              ? 'w-[360px] xl:w-[440px]'
              : 'w-[320px] xl:w-[400px]',
          )}
        >
          {isPublishOpen ? (
            <div
              className='animate-in fade-in slide-in-from-right-4 h-full duration-500'
              key='publish'
            >
              <PublishSidebar />
            </div>
          ) : isAskAIOpen ? (
            <div
              className='animate-in fade-in slide-in-from-right-4 h-full duration-500'
              key='ask-ai'
            >
              <FormAIPanel />
            </div>
          ) : isShareOpen && formId ? (
            <div
              className='animate-in fade-in slide-in-from-right-4 h-full duration-500'
              key='share'
            >
              <FormSharePanel
                formId={formId}
                formName={name}
                hasFileFields={hasFileFields}
                isPublished={isPublished}
                onClose={() => useFormStore.getState().setShareOpen(false)}
                onSeeEntries={() =>
                  // Asks about unsaved changes first, like the Back button.
                  useLeaveGuardStore.getState().requestLeave(() => {
                    void navigate({
                      params: { formId },
                      to: '/forms/$formId/entries',
                    })
                  })
                }
              />
            </div>
          ) : (
            <div
              className='animate-in fade-in slide-in-from-right-4 h-full duration-500'
              key='settings'
            >
              <FieldSettings />
            </div>
          )}
        </div>
      )}
    </div>
  )
}

Build.displayName = 'Build'
export default Build
