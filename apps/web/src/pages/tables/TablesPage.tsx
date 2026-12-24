import { useState } from 'react'
import ModuleTemplatesView from '@/components/common/templates/ModuleTemplatesView'
import TableCreate from '@/pages/settings/components/tables/TableCreate'
import TableEntries from '@/pages/settings/components/tables/TableEntries'
import { TablesList } from '@/pages/settings/components/tables/TablesSettings'
import TableWizard from '@/pages/settings/components/tables/TableWizard'
import useTemplateStudioStore from '@/pages/staff/templates/useTemplateStudioStore'
import authUserStore from '@/stores/authUserStore'
import { isPermissionVisible } from '@/utils/sessionPermissions'

type View =
  | { id: string; kind: 'edit' | 'entries' }
  | { kind: 'create'; manual?: boolean }
  | { kind: 'list' }

/**
 * The Tables menu: the tables the user may view, and each table's rows (add rows, import). People who can open Settings
 * also create tables here, and a table's managers edit or delete it.
 */
export default function TablesPage() {
  const session = authUserStore((state) => state.session)
  const canCreate = isPermissionVisible(
    'settings',
    session?.permissionKeys,
    session?.role,
  )
  // Making a template (Staff console): open the table builder straight away.
  const makingTemplate = useTemplateStudioStore(
    (state) => state.draft?.module === 'tables' && !state.draft.pending,
  )
  // Editing a template that already has a design: the builder opens with it.
  const templateColumns = useTemplateStudioStore((state) => {
    const d = state.draft
    const json = d?.module === 'tables' ? d.pending?.json : undefined
    const cols = (json as { columns?: unknown } | undefined)?.columns
    return Array.isArray(cols) ? cols : undefined
  })
  const [view, setView] = useState<View>(
    makingTemplate ? { kind: 'create', manual: true } : { kind: 'list' },
  )
  const toList = () => setView({ kind: 'list' })

  if (view.kind === 'entries') {
    return (
      <TableEntries
        tableId={view.id}
        onBack={toList}
        onBackToSettings={toList}
      />
    )
  }

  if (view.kind === 'create' || view.kind === 'edit') {
    return (
      <div className='flex h-full min-h-0 flex-col overflow-hidden'>
        {view.kind === 'create' && view.manual ? (
          <TableWizard
            initial={
              templateColumns
                ? ({
                    access: [],
                    columns: templateColumns,
                    description: '',
                    file: null,
                    name: '',
                    source: null,
                  } as never)
                : undefined
            }
            onBackToSettings={toList}
            onCancel={toList}
            onSaved={toList}
          />
        ) : view.kind === 'create' ? (
          <TableCreate
            startManual={view.manual}
            onBackToSettings={toList}
            onCancel={toList}
            onSaved={toList}
          />
        ) : (
          <TableWizard
            tableId={view.id}
            onBackToSettings={toList}
            onCancel={toList}
            onSaved={toList}
          />
        )}
      </div>
    )
  }

  return (
    <ModuleTemplatesView
      module='tables'
      padded
      onNew={
        canCreate
          ? {
              ai: () => setView({ kind: 'create' }),
              manual: () => setView({ kind: 'create', manual: true }),
            }
          : undefined
      }
      onOpenCopy={(id) => setView({ id, kind: 'edit' })}
    >
      <TablesList
        mode='use'
        onCreate={
          canCreate
            ? (manual) => setView({ kind: 'create', manual })
            : undefined
        }
        onEdit={(id) => setView({ id, kind: 'edit' })}
        onOpen={(id) => setView({ id, kind: 'entries' })}
      />
    </ModuleTemplatesView>
  )
}
