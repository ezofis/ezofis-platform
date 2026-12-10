import { useState } from 'react'
import TableEntries from '@/pages/settings/components/tables/TableEntries'
import { TablesList } from '@/pages/settings/components/tables/TablesSettings'

/**
 * The Tables menu: the tables the user may view, and each table's rows
 * (add rows, import). Creating and editing tables lives in Settings › Tables.
 */
export default function TablesPage() {
  const [openId, setOpenId] = useState<null | string>(null)

  if (openId) {
    return (
      <TableEntries
        tableId={openId}
        onBack={() => setOpenId(null)}
        onBackToSettings={() => setOpenId(null)}
      />
    )
  }

  return <TablesList mode='use' onOpen={setOpenId} />
}
