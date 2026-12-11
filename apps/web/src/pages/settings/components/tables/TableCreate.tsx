import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import {
  emptySession,
  fromTableDraft,
  type TableDraft,
  toTableDraft,
} from './tableChat'
import TableChatBuilder from './TableChatBuilder'
import TableWizard from './TableWizard'

/** New Table: the chat, or the step-by-step wizard (Build Manually) with what the chat made so far. */
export default function TableCreate({
  onBackToSettings,
  onCancel,
  onSaved,
}: {
  onBackToSettings: () => void
  onCancel: () => void
  onSaved: () => void
}) {
  const { t } = useLingui()
  // Kept here so the conversation is still there after a look at the wizard.
  const [session, setSession] = useState(emptySession)
  const [manual, setManual] = useState<null | TableDraft>(null)

  if (manual) {
    return (
      <TableWizard
        initial={manual}
        onBackToChat={(draft) => {
          setSession((current) => ({
            ...current,
            table: fromTableDraft(current.table, draft),
          }))
          setManual(null)
        }}
        onBackToSettings={onBackToSettings}
        onCancel={onCancel}
        onSaved={onSaved}
      />
    )
  }

  return (
    <TableChatBuilder
      session={session}
      onBackToSettings={onBackToSettings}
      onCancel={onCancel}
      onManual={() =>
        setManual(toTableDraft(session.table, t`Rows from the chat` + '.csv'))
      }
      onSaved={onSaved}
      onSessionChange={setSession}
    />
  )
}
