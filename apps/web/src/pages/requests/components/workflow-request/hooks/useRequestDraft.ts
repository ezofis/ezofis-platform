import { useEffect, useRef, useState } from 'react'
import {
  deleteWorkflowRequestDraft,
  getWorkflowRequestDraft,
  listWorkflowRequestDrafts,
  markWorkflowRequestDraftSubmitted,
  saveWorkflowRequestDraft,
} from '@/api/v6/workflowRequestDrafts'
import type { RequestDraftValues, RequestSnapshot } from '../utils/requestDraft'
import { readDraftValues, toDraftValues } from '../utils/requestDraft'

interface StoredDraft {
  id: string
  updatedAt: string
  values: RequestDraftValues
  version: number
}

/** The draft a failed Submit leaves behind: one per workflow and person. */
export const useRequestDraft = (workflowId: string) => {
  const [draft, setDraft] = useState<null | StoredDraft>(null)
  const stored = useRef<null | { id: string; version: number }>(null)

  useEffect(() => {
    let cancelled = false
    stored.current = null
    setDraft(null)
    if (!workflowId) return

    const load = async () => {
      const { data } = await listWorkflowRequestDrafts({ workflowId })
      // Newest first is not promised; portal drafts belong to the portal
      const candidates = data
        .filter((d) => !d.portalId && d.status === 'DRAFT')
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      for (const summary of candidates) {
        const { data: full } = await getWorkflowRequestDraft(summary.id)
        const values = readDraftValues(full?.formValues)
        if (!full || !values) continue
        if (cancelled) return
        stored.current = { id: full.id, version: full.version }
        setDraft({
          id: full.id,
          updatedAt: full.updatedAt,
          values,
          version: full.version,
        })
        return
      }
    }
    void load()
    return () => {
      cancelled = true
    }
  }, [workflowId])

  /** True when the draft was stored. */
  const keep = async (snapshot: RequestSnapshot) => {
    const id = stored.current?.id ?? crypto.randomUUID()
    const outcome = await saveWorkflowRequestDraft(id, {
      formValues: { ...toDraftValues(snapshot) },
      version: stored.current?.version ?? 0,
      workflowId,
    })
    if (outcome.kind !== 'saved') return false
    stored.current = { id, version: outcome.version }
    return true
  }

  const submitted = async (instanceId?: null | string) => {
    if (!stored.current) return
    await markWorkflowRequestDraftSubmitted(stored.current.id, instanceId)
    stored.current = null
    setDraft(null)
  }

  const discard = async () => {
    if (!stored.current) return
    await deleteWorkflowRequestDraft(stored.current.id)
    stored.current = null
    setDraft(null)
  }

  /** Hides the offer once opened; the draft stays until it is submitted. */
  const dismiss = () => setDraft(null)

  return { discard, dismiss, draft, keep, submitted }
}
