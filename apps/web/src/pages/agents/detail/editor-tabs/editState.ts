import { useLingui } from '@lingui/react/macro'
import type { LoadStatus } from '@/pages/workflows/components/settings/common/AgentReadOnlySections'
import { useAgentDetail } from '../AgentDetailContext'

/** Why the shared draft cannot be edited right now, in plain words (undefined: it can). */
export const useEditState = () => {
  const { t } = useLingui()
  const { session } = useAgentDetail()
  const { editor } = session
  const status: LoadStatus = editor.isLoading
    ? 'loading'
    : editor.isError
      ? 'error'
      : 'ready'
  const disabledReason = editor.isLoading
    ? t`Loading the agent...`
    : editor.isError || !editor.content
      ? t`The agent could not be loaded, so nothing can be edited here.`
      : undefined
  return { disabledReason, editor, failed: editor.isError, status }
}
