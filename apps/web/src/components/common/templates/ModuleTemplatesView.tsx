import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { type ReactNode, useEffect, useState } from 'react'
import { listSystemTemplates, type TemplateModule } from '@/api/v6/templates'
import { useFormStore } from '@/pages/form-builder/store/formStore'
import AiFormBuilder from '@/pages/forms/components/AiFormBuilder'
import AiWorkflowBuilder from '@/pages/workflows/components/AiWorkflowBuilder'
import useWorkflowStore from '@/pages/workflows/stores/useWorkflowStore'
import cn from '@/utils/cn'
import { type ModuleTabId } from './ModuleTabs'
import {
  type NewActions,
  templatesQueryKey,
  useCanCreateInModule,
} from './moduleTemplates'
import TemplateGallery from './TemplateGallery'
import useModuleTabsTopbarStore from './useModuleTabsTopbarStore'
import useModuleTemplateText from './useModuleTemplateText'

interface Props {
  /** The existing list, shown on the "My ..." tab. */
  children: ReactNode
  module: TemplateModule
  /** Agents only: the Agent Builder `create` action. */
  agentsCanCreate?: boolean
  /** Skip the tabs (the list is not on screen). */
  disabled?: boolean
  mineCount?: number
  /** The list sits without its own page padding (Tables, Folders): pad the tabs and gallery. */
  padded?: boolean
  /** Overrides where the + (new, from scratch) button goes. */
  onNew?: NewActions
  /** Overrides where a new copy opens (default: the module's builder). */
  onOpenCopy?: (id: string) => void
}

/** Where a copy opens: each module's existing builder / editor. */
/** The + button: where each module starts from scratch (`ai` only where it has an AI builder). */
const useOpenNew = (module: TemplateModule, openAi: () => void) => {
  const navigate = useNavigate()
  return (): NewActions | undefined => {
    switch (module) {
      case 'agents':
        return { manual: () => void navigate({ to: '/agents/new' }) }
      case 'folders':
        return {
          ai: () =>
            void navigate({
              search: { builder: 'ai', page: 'folder-configuration' } as never,
              to: '/settings',
            }),
          manual: () =>
            void navigate({
              search: {
                builder: 'manual',
                page: 'folder-configuration',
              } as never,
              to: '/settings',
            }),
        }
      case 'forms':
        return {
          ai: openAi,
          manual: () => {
            useFormStore.getState().resetForm()
            void navigate({ to: '/form-builder' })
          },
        }
      case 'workflows':
        return {
          ai: openAi,
          manual: () => {
            useWorkflowStore.getState().resetWorkflow()
            void navigate({
              params: { workflowId: 'new' },
              to: '/workflow-builder/$workflowId',
            })
          },
        }
      default:
        return undefined
    }
  }
}

const useOpenCopy = (module: TemplateModule) => {
  const navigate = useNavigate()
  return (id: string) => {
    switch (module) {
      case 'agents':
        void navigate({
          params: { slug: id, tab: 'overview' },
          to: '/agents/$slug/$tab',
        })
        break
      case 'folders':
        void navigate({ search: { repositoryId: id }, to: '/folders' })
        break
      case 'forms':
        void navigate({
          params: { formId: id },
          to: '/form-builder/$formId',
        })
        break
      case 'workflows':
        void navigate({
          params: { workflowId: id },
          to: '/workflow-builder/$workflowId',
        })
        break
      default:
        break
    }
  }
}

/**
 * Wraps a module's list with `My <Module> | Templates` tabs and a New button. Only people who may create in the
 * module see them; everyone else gets the plain list.
 */
const ModuleTemplatesView = ({
  agentsCanCreate,
  children,
  disabled,
  mineCount,
  module,
  padded,
  onNew,
  onOpenCopy,
}: Props) => {
  const canCreate = useCanCreateInModule(module, agentsCanCreate) && !disabled
  const text = useModuleTemplateText(module)
  const openCopy = useOpenCopy(module)
  const [aiOpen, setAiOpen] = useState(false)
  const navigate = useNavigate()
  const defaultNew = useOpenNew(module, () => setAiOpen(true))()
  const [tab, setTab] = useState<ModuleTabId>('mine')
  const templates = useQuery({
    enabled: canCreate,
    queryKey: templatesQueryKey(module),
    retry: false,
    queryFn: () => listSystemTemplates(module),
  })

  const setTopbarTabs = useModuleTabsTopbarStore((s) => s.set)
  const clearTopbarTabs = useModuleTabsTopbarStore((s) => s.clear)
  const templatesCount = templates.data?.length
  useEffect(() => {
    if (!canCreate) return
    setTopbarTabs({
      mineCount,
      mineLabel: text.mineLabel,
      templatesCount,
      value: tab,
      onChange: setTab,
    })
    return clearTopbarTabs
  }, [
    canCreate,
    clearTopbarTabs,
    mineCount,
    setTopbarTabs,
    tab,
    templatesCount,
    text.mineLabel,
  ])

  if (!canCreate) return <>{children}</>

  if (aiOpen && module === 'workflows') {
    return (
      <AiWorkflowBuilder
        onApply={(payload, promptName) => {
          const store = useWorkflowStore.getState()
          if (payload) {
            store.loadLegacyWorkflow(payload)
            store.setWorkflowStatus('draft')
            const name =
              promptName || payload.name || payload.settings?.general?.name
            if (name) store.setWorkflowName(name)
            store.setWorkflowDescription(
              payload.description ||
                payload.settings?.general?.description ||
                '',
            )
          } else {
            store.resetWorkflow()
          }
          void navigate({
            params: { workflowId: 'new' },
            to: '/workflow-builder/$workflowId',
          })
        }}
        onBack={() => setAiOpen(false)}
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

  if (aiOpen && module === 'forms') {
    return (
      <AiFormBuilder
        onApply={(payload) => {
          if (payload) useFormStore.getState().loadForm(payload)
          else useFormStore.getState().resetForm()
          void navigate({ to: '/form-builder' })
        }}
        onBack={() => setAiOpen(false)}
        onManualCreate={(formType) => {
          useFormStore.getState().resetForm()
          if (formType) useFormStore.getState().setFormType(formType)
          void navigate({ to: '/form-builder' })
        }}
      />
    )
  }

  return (
    <div className='flex h-full min-h-0 flex-1 flex-col'>
      {tab === 'templates' ? (
        <div
          className={cn(
            'flex min-h-0 flex-1 flex-col bg-surface p-4',
            !padded && module !== 'workflows' && '-m-4',
          )}
        >
          <TemplateGallery
            module={module}
            onCopied={(id) => (onOpenCopy ?? openCopy)(id)}
            onGoMine={() => setTab('mine')}
            onNew={onNew ?? defaultNew}
          />
        </div>
      ) : (
        children
      )}
    </div>
  )
}

export default ModuleTemplatesView
