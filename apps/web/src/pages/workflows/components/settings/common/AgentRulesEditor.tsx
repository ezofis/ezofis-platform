import { useLingui } from '@lingui/react/macro'
import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  agentDataApi,
  AgentDataIssues,
  type DataColumn,
  type RuleRow,
  type RulesModel,
} from '@/api/v6/agentData'
import { AgentConflictError } from '@/api/v6/agentDraft'
import Button from '@/components/base/button/Button'
import ConfirmDialog from '@/components/base/ConfirmDialog'
import {
  issueIndex,
  sameRows,
  type TextRow,
} from '../../../utils/agentDataModel'
import AgentDataGrid, { type GridColumn } from './AgentDataGrid'
import AgentDataHistory from './AgentDataHistory'
import AgentDataPasteDialog from './AgentDataPasteDialog'
import AgentDataSaveBar, { type DataSaveState } from './AgentDataSaveBar'
import { AgentLoading } from './AgentStates'

interface Props {
  name: string
  slug: string
  disabled?: boolean
  gated?: boolean
  onChanged: () => void
  onClose: () => void
  /** The rule set was removed from the agent: that saves the agent too. */
  onRemoved: () => void
}

const RULE_FIELDS = [
  'id',
  'category',
  'when',
  'then',
  'severity',
  'authority',
] as const

const normSeverity = (v: string) => {
  const s = v.trim().toLowerCase()
  if (s === 'block' || s === 'blocks' || s === 'blocking') return 'block'
  if (s === 'review' || s === 'needs review') return 'review'
  return 'info'
}

const toText = (rows: RuleRow[]): TextRow[] =>
  rows.map((r) => ({
    authority: r.authority ?? '',
    category: r.category ?? '',
    id: r.id ?? '',
    severity: r.severity ?? 'info',
    then: r.then ?? '',
    when: r.when ?? '',
  }))

/** Rule rows of one rule set: id, category, when, then, severity, authority. Rows the grid does not show (extra columns of an uploaded rule book, on/off) are kept. */
export default function AgentRulesEditor({
  disabled,
  gated,
  name,
  slug,
  onChanged,
  onClose,
  onRemoved,
}: Props) {
  const { t } = useLingui()
  const [model, setModel] = useState<RulesModel | null>(null)
  const [rows, setRows] = useState<TextRow[]>([])
  const [note, setNote] = useState('')
  const [state, setState] = useState<DataSaveState>({ kind: 'idle' })
  const [failed, setFailed] = useState(false)
  const [history, setHistory] = useState(false)
  const [paste, setPaste] = useState(false)
  const [remove, setRemove] = useState(false)
  const [removing, setRemoving] = useState(false)

  const adopt = useCallback((m: RulesModel) => {
    setModel(m)
    setRows(toText(m.rows))
  }, [])
  const load = useCallback(async () => {
    try {
      adopt(await agentDataApi.getRules(slug, name))
      setFailed(false)
    } catch {
      setFailed(true)
    }
  }, [adopt, slug, name])
  useEffect(() => {
    void load()
  }, [load])

  const columns: GridColumn[] = [
    { label: t`Rule id`, name: 'id' },
    { label: t`Category`, name: 'category' },
    { label: t`When it applies`, name: 'when', tall: true },
    { label: t`What to do`, name: 'then', tall: true },
    {
      label: t`Severity`,
      name: 'severity',
      options: [
        { id: 'info', name: t`Information` },
        { id: 'review', name: t`Needs review` },
        { id: 'block', name: t`Blocks` },
      ],
    },
    { label: t`Authority`, name: 'authority' },
  ]

  const original = useMemo(() => (model ? toText(model.rows) : []), [model])
  const dirty = !!model && !sameRows(rows, original)
  const idIssues = useMemo(() => {
    const out: Array<{ column: string; message: string; row: number }> = []
    const seen = new Map<string, number>()
    rows.forEach((r, i) => {
      if (!r.id.trim() && !r.when.trim() && !r.then.trim()) return
      if (!r.id.trim())
        out.push({
          column: 'id',
          message: t`Rule ${i + 1}: give the rule an id.`,
          row: i + 1,
        })
      else if (seen.has(r.id.trim().toUpperCase()))
        out.push({
          column: 'id',
          message: t`Rule ${i + 1}: the id '${r.id}' is already used by rule ${seen.get(r.id.trim().toUpperCase())}.`,
          row: i + 1,
        })
      else seen.set(r.id.trim().toUpperCase(), i + 1)
    })
    return out
  }, [rows, t])
  const issues = useMemo(
    () =>
      issueIndex([
        ...idIssues,
        ...(state.kind === 'invalid' ? state.issues : []),
      ]),
    [idIssues, state],
  )

  const save = async () => {
    if (!model) return
    if (idIssues.length) return setState({ issues: idIssues, kind: 'invalid' })
    setState({ kind: 'saving' })
    const byId = new Map(model.rows.map((r) => [r.id, r]))
    const body: RuleRow[] = rows
      .filter((r) => RULE_FIELDS.some((f) => r[f].trim()))
      .map((r) => {
        const old = byId.get(r.id.trim())
        return {
          authority: r.authority,
          category: r.category,
          enabled: old?.enabled,
          extra: old?.extra,
          id: r.id.trim(),
          severity: r.severity as RuleRow['severity'],
          then: r.then,
          when: r.when,
        }
      })
    try {
      const out = await agentDataApi.saveRules(
        slug,
        name,
        model.etag,
        body,
        note.trim() || undefined,
      )
      if (out.rules) adopt(out.rules)
      setNote('')
      setState({ kind: 'saved', live: out.live, revision: out.revision })
      onChanged()
    } catch (e) {
      if (e instanceof AgentConflictError) setState({ kind: 'conflict' })
      else if (e instanceof AgentDataIssues)
        setState({ issues: e.issues, kind: 'invalid' })
      else setState({ kind: 'error' })
    }
  }

  const doRemove = async () => {
    if (!model) return
    setRemoving(true)
    try {
      await agentDataApi.deleteRules(slug, name, model.etag)
      onRemoved()
    } catch (e) {
      if (e instanceof AgentConflictError) setState({ kind: 'conflict' })
      else if (e instanceof AgentDataIssues)
        setState({ issues: e.issues, kind: 'invalid' })
      else setState({ kind: 'error' })
    } finally {
      setRemoving(false)
      setRemove(false)
    }
  }

  if (failed)
    return (
      <p
        className='text-12 text-red-10'
        role='alert'
      >{t`This rule set could not be loaded.`}</p>
    )
  if (!model) return <AgentLoading label={t`Loading the rules…`} />
  const pasteColumns: DataColumn[] = RULE_FIELDS.map((n) => ({
    name: n,
    type: 'text',
  }))

  return (
    <div className='space-y-2.5' data-testid={`agent-rules-editor-${name}`}>
      <div className='flex items-center justify-between gap-2'>
        <div className='min-w-0'>
          <div className='truncate text-13 font-medium text-gray-12'>
            {name}
          </div>
          <div className='text-11 text-gray-9'>
            {t`Revision ${model.revision}`}
            {model.has_draft ? ` · ${t`a draft is waiting`}` : ''}
            {model.uploaded
              ? ` · ${t`started from an uploaded rule book`}`
              : ''}
          </div>
        </div>
        <div className='flex shrink-0 items-center gap-1'>
          <Button
            color='red'
            data-testid='rules-remove'
            disabled={disabled}
            label={t`Remove from agent`}
            size='xs'
            variant='ghost'
            onClick={() => setRemove(true)}
          />
          <Button
            color='gray'
            label={t`Back`}
            size='xs'
            variant='ghost'
            onClick={onClose}
          />
        </div>
      </div>
      <Button
        color='gray'
        data-testid='data-paste'
        disabled={disabled}
        icon='lucide:clipboard-paste'
        label={t`Paste from a sheet`}
        size='xs'
        variant='outline'
        onClick={() => setPaste(true)}
      />
      <AgentDataGrid
        addLabel={t`Add a rule`}
        columns={columns}
        disabled={disabled}
        issues={issues}
        keys={['id']}
        rows={rows}
        onChange={(next) =>
          setRows(next.map((r) => ({ ...r, severity: r.severity || 'info' })))
        }
      />
      {idIssues.length && dirty ? (
        <p className='text-11 text-red-10' data-testid='data-local-issues'>
          {idIssues[0].message}
        </p>
      ) : null}
      <AgentDataSaveBar
        dirty={dirty}
        disabled={disabled}
        gated={gated}
        note={note}
        state={state}
        onHistory={() => setHistory(true)}
        onNote={setNote}
        onReload={() => void load().then(() => setState({ kind: 'idle' }))}
        onSave={() => void save()}
      />
      <AgentDataPasteDialog
        columns={pasteColumns}
        opened={paste}
        onAdd={(added, mode) => {
          const fixed = added.map((r) => ({
            ...r,
            severity: normSeverity(r.severity),
          }))
          setRows(
            mode === 'replace'
              ? fixed
              : [
                  ...rows.filter((r) => RULE_FIELDS.some((f) => r[f])),
                  ...fixed,
                ],
          )
        }}
        onClose={() => setPaste(false)}
      />
      <AgentDataHistory
        coll='rules'
        disabled={disabled}
        name={name}
        opened={history}
        slug={slug}
        onChanged={() => {
          void load()
          onChanged()
        }}
        onClose={() => setHistory(false)}
      />
      <ConfirmDialog
        cancelLabel={t`Cancel`}
        confirmLabel={t`Remove`}
        description={t`The agent stops using this rule set. Its revisions are kept, so the agent can be rolled back.`}
        isConfirming={removing}
        opened={remove}
        title={t`Remove ${name}?`}
        variant='danger'
        onCancel={() => setRemove(false)}
        onConfirm={() => void doRemove()}
      />
    </div>
  )
}
