import { useState } from 'react'
import ModuleTemplatesView from '@/components/common/templates/ModuleTemplatesView'
import TableCreate from '@/pages/settings/components/tables/TableCreate'
import TableEntries from '@/pages/settings/components/tables/TableEntries'
import { TablesList } from '@/pages/settings/components/tables/TablesSettings'
import TableWizard from '@/pages/settings/components/tables/TableWizard'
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
  const [view, setView] = useState<View>({ kind: 'list' })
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
