import { useLingui } from '@lingui/react/macro'
import { useNavigate } from '@tanstack/react-router'
import { useState } from 'react'
import { openApSetupPreview } from '@/pages/dashboard/workflows/setupPreview'
import useSettingsOriginBreadcrumbs from '@/pages/settings/hooks/useSettingsOriginBreadcrumbs'
import AiWorkflowBuilder from './components/AiWorkflowBuilder'
import Table from './components/Table'
import useWorkflowStore from './stores/useWorkflowStore'

const WorkflowsPage = () => {
  const { t } = useLingui()
  const navigate = useNavigate()
  const [showAiBuilder, setShowAiBuilder] = useState(false)
  useSettingsOriginBreadcrumbs(t`Workflows`)

  const handleCreate = () => {
    setShowAiBuilder(true)
  }

  if (showAiBuilder) {
    return (
      <AiWorkflowBuilder
        onApply={(payload, promptName) => {
          if (payload) {
            const store = useWorkflowStore.getState()
            store.loadLegacyWorkflow(payload)
            store.setWorkflowStatus('draft')
            const name =
              promptName || payload.name || payload.settings?.general?.name
            const description =
              payload.description ||
              payload.settings?.general?.description ||
              ''
            if (name) store.setWorkflowName(name)
            store.setWorkflowDescription(description)
          } else {
            useWorkflowStore.getState().resetWorkflow()
          }
          void navigate({
            params: { workflowId: 'new' },
            to: '/workflow-builder/$workflowId',
          })
        }}
        onApSetup={() => {
          // The AP setup runs on the dashboard, as it does after onboarding.
          openApSetupPreview()
          void navigate({ to: '/' })
        }}
        onBack={() => setShowAiBuilder(false)}
        onManualCreate={() => {
          useWorkflowStore.getState().resetWorkflow()
          void navigate({
            params: { workflowId: 'new' },
            to: '/workflow-builder/$workflowId',
          })
        }}
      />
    )
  }

  return (
    <div className='flex h-full min-h-0 flex-col'>
      <div className='bg-surface-muted/50 flex min-h-0 flex-1 flex-col overflow-hidden p-4'>
        <Table onCreate={handleCreate} />
      </div>
    </div>
  )
}

WorkflowsPage.displayName = 'WorkflowsPage'
export default WorkflowsPage
