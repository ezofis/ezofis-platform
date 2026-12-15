import { useEffect, useMemo, useState } from 'react'

import { formatDate, runLimited } from '../api/items'
import {
  getWorkflow,
  getWorkflowForm,
  hasStartForm,
  linkDocumentToRequest,
  listMyRequests,
  listWorkflows,
  missingWfRequired,
  prefillByLabel,
  startRequest,
  type MyRequest,
  type StagedDocument,
  type WfForm,
  type WorkflowSummary,
} from '../api/workflows'
import { config } from '../config'
import { openInBrowser } from '../office/browser'
import { DatePicker } from '../ui/DatePicker'
import { Icon } from '../ui/icons'
import { Select } from '../ui/Select'
import { Sheet } from '../ui/Sheet'
import { ErrorState, Loading } from '../ui/States'
import { logIssue } from '../log'

/** What a workflow sheet works on: documents already in EZOFIS (the saved email first, or a document from Find). */
/** Opens the Start or Link workflow sheet for some documents; `onDone` gets a one-line result. */
export type OpenWorkflow = (kind: 'start' | 'link', target: WorkflowTarget, onDone?: (summary: string) => void) => void

export interface WorkflowTarget {
  /** Shown in the chip at the top, e.g. the email subject with its attachment count. */
  label: string
  isEmail: boolean
  documents: StagedDocument[]
  /** Known values (field name or label → value) used to pre-fill a workflow form. */
  known: Record<string, string>
}

interface SheetProps {
  target: WorkflowTarget
  onClose: () => void
  onToast: (text: string) => void
  /** Called with a one-line result, e.g. "Expense Approval · EXP-2026-92 submitted". */
  onDone: (summary: string) => void
}

function errorText(e: unknown, fallback: string): string {
  return e instanceof Error && e.message ? e.message : fallback
}

function DocChip({ target }: { target: WorkflowTarget }) {
  return (
    <div className="docchip">
      <span className={target.isEmail ? 'blu' : 'v'}>
        <Icon name={target.isEmail ? 'mail' : 'file'} size={16} stroke={1.8} />
      </span>
      <span className="n">{target.label}</span>
    </div>
  )
}

/** Picks the workflow whose name shares a word with the document type (e.g. "Invoice" → "Invoice Approval"). */
export function suggestWorkflow(workflows: WorkflowSummary[], known: Record<string, string>): string {
  const type = Object.entries(known).find(([k]) => /document.?type|doc.?type|^type$/i.test(k))?.[1]?.toLowerCase()
  if (!type) return ''
  return workflows.find((w) => w.name.toLowerCase().includes(type))?.id ?? ''
}

/**
 * The published workflows. `selectId`: the sheet's workflow list, focused once it is filled in (guide §4.20: the
 * first field of a sheet has the focus; the list is disabled while it loads), unless something else has the focus.
 */
function useWorkflows(onError: (text: string) => void, selectId: string) {
  const [workflows, setWorkflows] = useState<WorkflowSummary[] | null>(null)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!workflows) return
    const el = document.getElementById(selectId)
    if (el && (!document.activeElement || document.activeElement === document.body)) el.focus()
  }, [workflows, selectId])
  useEffect(() => {
    let alive = true
    setWorkflows(null)
    onError('')
    listWorkflows()
      .then((list) => alive && setWorkflows(list))
      .catch((e: unknown) => {
        if (!alive) return
        logIssue('Workflow', 'Could not load the workflows', e)
        setWorkflows([])
        onError(errorText(e, "Couldn't load the workflows. Please try again."))
      })
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt])
  return [workflows, () => setAttempt((n) => n + 1)] as const
}

/* ---------- Start a workflow request ---------- */

export function StartWorkflowSheet({ target, onClose, onToast, onDone }: SheetProps) {
  const [loadError, setLoadError] = useState<string | null>(null)
  const [workflows, reloadWorkflows] = useWorkflows(setLoadError, 'wf')
  const [wfId, setWfId] = useState('')
  const [form, setForm] = useState<WfForm | null>(null)
  const [formLoading, setFormLoading] = useState(false)
  const [values, setValues] = useState<Record<string, string>>({})
  const [filled, setFilled] = useState<Set<string>>(new Set())
  const [showErr, setShowErr] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [withForm, setWithForm] = useState<Set<string>>(new Set())

  useEffect(() => {
    if (workflows && !wfId) {
      const suggested = suggestWorkflow(workflows, target.known)
      if (suggested) void choose(suggested)
    }
    // "· has form" next to each workflow, as in the prototype (looked up 4 at a time, cached).
    if (workflows?.length) {
      let alive = true
      void runLimited(
        workflows.map((w) => () => hasStartForm(w.id).then((has) => has && alive && setWithForm((cur) => new Set(cur).add(w.id)))),
        4,
      )
      return () => {
        alive = false
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workflows])

  async function choose(id: string) {
    setWfId(id)
    setForm(null)
    setValues({})
    setShowErr(false)
    if (!id) return
    setFormLoading(true)
    try {
      const wf = await getWorkflow(id)
      const parsed: WfForm = wf.formId
        ? await getWorkflowForm(wf.formId)
        : { fields: [], required: [], hasTables: false, blockers: [], hasRules: false }
      const pre = prefillByLabel(parsed.fields, target.known)
      setForm(parsed)
      setValues(pre)
      setFilled(new Set(Object.keys(pre)))
      // Guide §6.10: a new workflow's form opens with its first field focused.
      const first = parsed.fields.find((f) => !f.readOnly)
      if (first) window.setTimeout(() => document.getElementById(`wff-${first.id}`)?.focus(), 0)
    } catch (e) {
      logIssue('Workflow', 'Could not load the workflow and its form', e)
      setForm({ fields: [], required: [], hasTables: false, blockers: [errorText(e, "Couldn't load this workflow. Choose it again, or open it in EZOFIS.")], hasRules: false })
    } finally {
      setFormLoading(false)
    }
  }

  const missing = form ? missingWfRequired(form.fields, values) : []
  const blocked = (form?.blockers.length ?? 0) > 0
  const wfName = workflows?.find((w) => w.id === wfId)?.name ?? ''

  async function submit() {
    if (!wfId) {
      setShowErr(true)
      onToast('Please choose a workflow')
      return
    }
    if (!form || blocked) return
    if (missing.length) {
      setShowErr(true)
      document.getElementById(`wff-${missing[0]!.id}`)?.focus()
      onToast(`Please fill: ${missing.map((f) => f.label).join(', ')}`)
      return
    }
    setSubmitting(true)
    try {
      const started = await startRequest(wfId, form.fields, values, target.documents)
      const no = started.requestNo || 'Request'
      onToast(`Request ${no} submitted to ${wfName}`)
      onDone(`${wfName} · ${no} submitted`)
      onClose()
    } catch (e) {
      logIssue('Workflow', 'Could not start the request', e)
      onToast(errorText(e, "The request couldn't be started. Please try again."))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Sheet
      title="Start a workflow request"
      onClose={onClose}
      footer={
        <>
          <button className="btn full" onClick={onClose} disabled={submitting}>
            Cancel
          </button>
          {blocked ? (
            <button className="btn pri full" onClick={() => openInBrowser(`${config.webBaseUrl}/requests`)}>
              <Icon name="open" size={16} />
              Open in EZOFIS
            </button>
          ) : (
            <button className="btn pri full" onClick={() => void submit()} disabled={submitting || formLoading}>
              <Icon name="flow" size={16} />
              {submitting ? 'Submitting…' : 'Submit request'}
            </button>
          )}
        </>
      }
    >
      <DocChip target={target} />
      {loadError && <ErrorState compact message={loadError} onRetry={reloadWorkflows} />}
      <div className="fld">
        <label className="lbl" htmlFor="wf">
          Workflow <span className="req">*</span>
        </label>
        <Select
          id="wf"
          value={wfId}
          options={(workflows ?? []).map((w) => ({ value: w.id, label: w.name + (withForm.has(w.id) ? ' · has form' : '') }))}
          placeholder={workflows ? 'Select a workflow…' : 'Loading…'}
          warn={showErr && !wfId}
          disabled={!workflows || submitting}
          onChange={(id) => void choose(id)}
        />
      </div>

      {formLoading && <Loading compact text="Loading the form…" />}

      {form && blocked && (
        <div className="banner" role="status">
          <span className="or">
            <Icon name="info" size={16} />
          </span>
          <span>
            This request needs EZOFIS: {form.blockers[0]} Open it in EZOFIS to start it there.
          </span>
        </div>
      )}

      {form && !blocked && form.fields.length === 0 && (
        <div className="banner ok">
          <span className="g">
            <Icon name="check" size={16} />
          </span>
          No form needed – the {target.isEmail ? 'email and attachments are' : 'document is'} submitted as is.
        </div>
      )}

      {form && !blocked && form.fields.length > 0 && (
        <div className="wfcard">
          <div className="wfcard-head">
            <span className="wfcard-ic">
              <Icon name="flow" size={16} />
            </span>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div className="wfcard-title">{wfName} form</div>
              <div className="meta">Filled by EZOFIS AI from the {target.isEmail ? 'email' : 'document'} – please check</div>
            </div>
          </div>
          <div className="wfform">
            {missing.length ? (
              <div className="banner">
                <span className="or">
                  <Icon name="info" size={16} />
                </span>
                {missing.length} required field{missing.length > 1 ? 's need' : ' needs'} to be filled.
              </div>
            ) : (
              <div className="banner ok">
                <span className="g">
                  <Icon name="check" size={16} />
                </span>
                Form complete – ready to submit.
              </div>
            )}
            {form.fields.map((f) => {
              const v = values[f.id] ?? ''
              const id = `wff-${f.id}`
              const warn = f.required && !v.trim() && showErr ? ' warn' : ''
              const set = (next: string) => {
                setValues((cur) => ({ ...cur, [f.id]: next }))
                setFilled((cur) => {
                  const s = new Set(cur)
                  s.delete(f.id)
                  return s
                })
              }
              return (
                <div key={f.id} className="fld">
                  <div className="lbl lrow">
                    <label htmlFor={id}>
                      {f.label} {f.required && <span className="req">*</span>}
                    </label>
                    {filled.has(f.id) && v && (
                      <span className="v" title="Filled by EZOFIS AI">
                        <Icon name="scan" size={15} />
                        <span className="sr">Filled by EZOFIS AI</span>
                      </span>
                    )}
                  </div>
                  {f.kind === 'select' || f.kind === 'yesno' ? (
                    <Select id={id} value={v} options={f.options} warn={!!warn} disabled={f.readOnly || submitting} onChange={set} />
                  ) : f.kind === 'date' ? (
                    <DatePicker id={id} value={v} warn={!!warn} disabled={f.readOnly || submitting} onChange={set} />
                  ) : f.kind === 'textarea' ? (
                    <textarea id={id} className={`inp${warn}`} value={v} disabled={f.readOnly || submitting} onChange={(e) => set(e.target.value)} />
                  ) : (
                    <input
                      id={id}
                      className={`inp${warn}`}
                      type={f.kind === 'datetime' ? 'datetime-local' : f.kind}
                      value={v}
                      placeholder={`Enter ${f.label}`}
                      disabled={f.readOnly || submitting}
                      onChange={(e) => set(e.target.value)}
                    />
                  )}
                </div>
              )
            })}
          </div>
        </div>
      )}
    </Sheet>
  )
}

/* ---------- Link to an existing request ---------- */

export function LinkWorkflowSheet({ target, onClose, onToast, onDone }: SheetProps) {
  const [loadError, setLoadError] = useState<string | null>(null)
  const [workflows, reloadWorkflows] = useWorkflows(setLoadError, 'lwf')
  const [wfId, setWfId] = useState('')
  const [requests, setRequests] = useState<MyRequest[] | null>(null)
  const [reqError, setReqError] = useState<string | null>(null)
  const [reqAttempt, setReqAttempt] = useState(0)
  const [q, setQ] = useState('')
  const [picked, setPicked] = useState('')
  const [linking, setLinking] = useState(false)
  const [counts, setCounts] = useState<Record<string, number>>({})

  useEffect(() => {
    setRequests(null)
    setPicked('')
    setReqError(null)
    if (!wfId) return
    let alive = true
    listMyRequests(wfId)
      .then((list) => {
        if (!alive) return
        setRequests(list)
        setCounts((c) => ({ ...c, [wfId]: list.length }))
      })
      .catch((e: unknown) => {
        if (!alive) return
        logIssue('Workflow', 'Could not load your requests in this workflow', e)
        setRequests([])
        setReqError(errorText(e, "Couldn't load your requests. Please try again."))
      })
    return () => {
      alive = false
    }
  }, [wfId, reqAttempt])

  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase()
    return (requests ?? []).filter((r) => !needle || `${r.requestNo} ${r.stage} ${r.raisedBy}`.toLowerCase().includes(needle))
  }, [requests, q])
  const wfName = workflows?.find((w) => w.id === wfId)?.name ?? ''

  async function link() {
    if (!wfId) {
      onToast('Please choose a workflow first')
      return
    }
    const req = requests?.find((r) => r.instanceId === picked)
    if (!req) {
      onToast('Please choose a request')
      return
    }
    setLinking(true)
    const failed: string[] = []
    for (const doc of target.documents) {
      try {
        await linkDocumentToRequest(wfId, req.instanceId, doc)
      } catch (e) {
        logIssue('Workflow', `Could not link ${doc.fileName} to the request`, e)
        failed.push(`${doc.fileName}: ${errorText(e, 'not linked')}`)
      }
    }
    setLinking(false)
    if (failed.length === target.documents.length) {
      onToast(`Couldn't link to the request. ${failed[0]}`)
      return
    }
    const no = req.requestNo || 'the request'
    onToast(failed.length ? `Linked to ${no}, but ${failed.length} file(s) failed` : `Linked to ${no} (${wfName})`)
    onDone(`${wfName} · linked to ${no}`)
    onClose()
  }

  return (
    <Sheet
      title="Link to a workflow"
      onClose={onClose}
      footer={
        <>
          <button className="btn full" onClick={onClose} disabled={linking}>
            Cancel
          </button>
          <button className="btn pri full" onClick={() => void link()} disabled={linking}>
            <Icon name="flowlink" size={16} />
            {linking ? 'Linking…' : `Link ${target.isEmail ? 'email' : 'document'}`}
          </button>
        </>
      }
    >
      <DocChip target={target} />
      {loadError && <ErrorState compact message={loadError} onRetry={reloadWorkflows} />}
      <div className="fld">
        <label className="lbl" htmlFor="lwf">
          1. Workflow <span className="req">*</span>
        </label>
        <Select
          id="lwf"
          value={wfId}
          options={(workflows ?? []).map((w) => ({ value: w.id, label: w.name + (counts[w.id] !== undefined ? ` (${counts[w.id]})` : '') }))}
          placeholder={workflows ? 'Select a workflow…' : 'Loading…'}
          disabled={!workflows || linking}
          onChange={(id) => {
            setWfId(id)
            // Guide §6.11: after choosing a workflow, the request search has the focus.
            if (id) window.setTimeout(() => document.getElementById('rq')?.focus(), 0)
          }}
        />
      </div>
      {!wfId ? (
        <div className="empty" style={{ padding: '24px 12px' }}>
          <Icon name="flowlink" size={28} stroke={1.6} />
          <br />
          Choose a workflow to see its requests.
        </div>
      ) : (
        <>
          <label className="lbl" htmlFor="rq">
            2. Request <span className="req">*</span>
          </label>
          <div className="sbox small">
            <span className="v">
              <Icon name="search" size={16} />
            </span>
            <input id="rq" autoComplete="off" placeholder="Search request number, e.g. REQ-2026-0412" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          {requests === null && <Loading compact text="Loading your requests…" />}
          {reqError && <ErrorState compact message={reqError} onRetry={() => setReqAttempt((n) => n + 1)} />}
          {requests && !reqError && requests.length === 0 && (
            <div className="empty" style={{ padding: 16 }}>
              You have no open requests in {wfName}.
            </div>
          )}
          {shown.map((r) => (
            <label key={r.instanceId} className="opt wf">
              <input type="radio" name="req" value={r.instanceId} checked={picked === r.instanceId} onChange={() => setPicked(r.instanceId)} />
              <span style={{ flex: 1, minWidth: 0 }}>
                <span className="req-no">{r.requestNo || 'Request'}</span>
                <span className="req-sub">
                  {[r.raisedBy, r.date ? formatDate(r.date) : ''].filter(Boolean).join(' · ')}
                </span>
              </span>
              {r.stage && <span className="pill">{r.stage}</span>}
            </label>
          ))}
          {requests && requests.length > 0 && shown.length === 0 && (
            <p className="empty" style={{ padding: 16 }}>
              No request matches that number in {wfName}.
            </p>
          )}
        </>
      )}
    </Sheet>
  )
}
