import { useLingui } from '@lingui/react/macro'
import { useEdges, useNodes } from '@xyflow/react'
import { useState } from 'react'
import {
  applyDesignChanges,
  type DesignChange,
} from '@/api/v6/workflowAssistant'
import showToast from '@/components/base/toast/showToast'
import useWorkflowStore from '../../stores/useWorkflowStore'
import { hasUnsavedWorkflowChanges } from '../../utils/workflowSnapshot'
import type { Answer } from './AskAiBar'
import showNotConnected from './showNotConnected'

/**
 * Apply for an EZOFIS AI answer: stores its changes through the design API and
 * reloads the builder so the canvas shows them. Unsaved canvas edits would be
 * lost by the reload (and would overwrite the change on the next save), so
 * the user saves first. Answers without changes keep the "not connected" toast.
 */
export default function useApplyAnswer() {
  const { t } = useLingui()
  const nodes = useNodes()
  const edges = useEdges()
  const workflowId = useWorkflowStore((s) => s.workflowId)
  const [applying, setApplying] = useState(false)
  const [done, setDone] = useState(false)

  const apply = async (answer: Answer) => {
    if (!answer.changes?.length || !answer.etag || !workflowId) {
      showNotConnected()
      return
    }
    if (hasUnsavedWorkflowChanges(nodes, edges)) {
      showToast({
        message: t`Save your changes first, then ask EZOFIS AI again.`,
        toastTitle: t`Unsaved changes`,
        variant: 'info',
      })
      return
    }
    setApplying(true)
    try {
      await applyDesignChanges(
        workflowId,
        answer.etag,
        answer.changes as DesignChange[],
      )
      setApplying(false)
      setDone(true)
      showToast({
        message: t`The change is saved. Reloading the workflow…`,
        toastTitle: t`Done`,
        variant: 'success',
      })
      setTimeout(() => window.location.reload(), 800)
    } catch (e: any) {
      const status = e?.response?.status
      const body = e?.response?.data
      showToast({
        message:
          status === 409
            ? t`The workflow changed after this answer. Ask again to get a fresh suggestion.`
            : body?.message ||
              body?.error ||
              t`This change could not be applied.`,
        toastTitle: t`Not applied`,
        variant: 'error',
      })
      setApplying(false)
    }
  }

  return { applying, apply, done }
}
