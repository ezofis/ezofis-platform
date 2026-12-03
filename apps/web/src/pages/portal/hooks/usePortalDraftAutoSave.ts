import { useCallback, useEffect, useRef, useState } from 'react'
import {
  deleteWorkflowRequestDraft,
  markWorkflowRequestDraftSubmitted,
  saveWorkflowRequestDraft,
} from '@/api/v6/workflowRequestDrafts'

export type DraftSaveStatus = 'error' | 'idle' | 'saved' | 'saving'

const SAVE_DELAY_MS = 1500
const RETRY_DELAYS_MS = [5000, 15000, 30000]

type Options = {
  // Null until the draft id is known (new submission or the draft being reopened)
  draftId: null | string
  // False while the form is loading, or once the request is submitted
  enabled: boolean
  // Version the reopened draft was loaded at (0 for a new submission)
  initialVersion: number
  portalId?: string
  // True once the user has typed or clicked in the form. Until then changes are
  // the form filling itself in (defaults, lookups) and are not saved.
  userEdited: boolean
  values: Record<string, unknown>
  workflowId: string
}

/**
 * Saves the form as a draft a moment after the user stops typing. One save runs
 * at a time and always sends the newest values; the version it sends stops an
 * older save from overwriting a newer one. Nothing is saved until the user has
 * edited the form, so opening a form and leaving leaves no draft behind.
 */
export const usePortalDraftAutoSave = ({
  draftId,
  enabled,
  initialVersion,
  portalId,
  userEdited,
  values,
  workflowId,
}: Options) => {
  const [status, setStatus] = useState<DraftSaveStatus>('idle')
  const versionRef = useRef(initialVersion)
  const savedJsonRef = useRef<null | string>(null)
  const latestRef = useRef({ draftId, portalId, values, workflowId })
  const inFlightRef = useRef(false)
  // The save now running, so a discard can wait for it
  const savingRef = useRef<null | Promise<unknown>>(null)
  const stoppedRef = useRef(false)
  const timerRef = useRef<number | undefined>(undefined)
  const retryRef = useRef(0)
  // Set by markSubmitted; a save still running then is marked submitted after it lands
  const submittedRef = useRef<{ instanceId?: null | string } | null>(null)

  latestRef.current = { draftId, portalId, values, workflowId }

  // A different draft (or a fresh form) starts over
  useEffect(() => {
    versionRef.current = initialVersion
    savedJsonRef.current = null
    stoppedRef.current = false
    submittedRef.current = null
    retryRef.current = 0
    setStatus('idle')
  }, [draftId, initialVersion])

  const runSave = useCallback(async () => {
    if (inFlightRef.current || stoppedRef.current) return
    const {
      draftId: id,
      portalId: portal,
      values: current,
      workflowId: wf,
    } = latestRef.current
    if (!id || !wf) return
    const json = JSON.stringify(current)
    if (json === savedJsonRef.current) return

    inFlightRef.current = true
    setStatus('saving')
    const request = saveWorkflowRequestDraft(id, {
      formValues: current,
      portalId: portal,
      version: versionRef.current,
      workflowId: wf,
    })
    savingRef.current = request
    const outcome = await request
    inFlightRef.current = false
    if (stoppedRef.current) {
      if (outcome.kind === 'saved' && submittedRef.current) {
        await markWorkflowRequestDraftSubmitted(
          id,
          submittedRef.current.instanceId,
        )
      }
      return
    }

    if (outcome.kind === 'saved') {
      versionRef.current = outcome.version
      savedJsonRef.current = json
      retryRef.current = 0
      setStatus('saved')
    } else if (outcome.kind === 'conflict' && !outcome.submitted) {
      // Saved from another tab: this tab holds what the user just typed, so it wins
      versionRef.current = outcome.currentVersion
      void runSave()
      return
    } else if (outcome.kind === 'conflict' || outcome.kind === 'gone') {
      // Already submitted, or no longer this user's draft: stop saving
      stoppedRef.current = true
      setStatus('idle')
      return
    } else {
      setStatus('error')
      const delay =
        RETRY_DELAYS_MS[Math.min(retryRef.current, RETRY_DELAYS_MS.length - 1)]
      retryRef.current += 1
      window.clearTimeout(timerRef.current)
      timerRef.current = window.setTimeout(() => void runSave(), delay)
      return
    }

    // Values changed while this save ran
    if (JSON.stringify(latestRef.current.values) !== savedJsonRef.current) {
      void runSave()
    }
  }, [])

  useEffect(() => {
    if (!enabled || !draftId || stoppedRef.current) return
    const json = JSON.stringify(values)
    // Until the user edits, the form's own filling-in moves the starting point
    if (savedJsonRef.current === null || !userEdited) {
      savedJsonRef.current = json
      return
    }
    if (json === savedJsonRef.current) return
    window.clearTimeout(timerRef.current)
    timerRef.current = window.setTimeout(() => void runSave(), SAVE_DELAY_MS)
  }, [draftId, enabled, runSave, userEdited, values])

  useEffect(() => () => window.clearTimeout(timerRef.current), [])

  // Call once the request is created: no more saves, and the draft leaves the list
  const markSubmitted = useCallback(async (instanceId?: null | string) => {
    stoppedRef.current = true
    submittedRef.current = { instanceId }
    window.clearTimeout(timerRef.current)
    const id = latestRef.current.draftId
    if (!id || versionRef.current === 0) return
    await markWorkflowRequestDraftSubmitted(id, instanceId)
  }, [])

  // Deletes the draft for good. Returns an error message, or '' once it is gone.
  const discard = useCallback(async () => {
    stoppedRef.current = true
    window.clearTimeout(timerRef.current)
    const id = latestRef.current.draftId
    if (!id) return ''
    // A save still running would create the draft again after the delete
    await savingRef.current
    const { error } = await deleteWorkflowRequestDraft(id)
    if (error) {
      // The draft is still there: keep saving to it
      stoppedRef.current = false
      void runSave()
    }
    return error
  }, [runSave])

  return { discard, markSubmitted, status }
}
