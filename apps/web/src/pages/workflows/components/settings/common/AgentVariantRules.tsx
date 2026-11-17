import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import { agentDataApi, type VariantForm } from '@/api/v6/agentData'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import {
  duplicateRow,
  emptyRow,
  type TextRow,
} from '../../../utils/agentDataModel'
import AgentVariantRuleForm, { blankVariantForm } from './AgentVariantRuleForm'
import AgentVariantTest from './AgentVariantTest'

interface Props {
  otherTables: string[]
  rows: TextRow[]
  slug: string
  /** Readable sentence of each saved row (from the server). */
  summaries: string[]
  tableName: string
  disabled?: boolean
  onRows: (rows: TextRow[]) => void
}

const COLUMNS = [
  'key',
  'variant',
  'order',
  'title',
  'rule_ids',
  'action',
  'requires_categories',
  'forbids_categories',
  'requires_facts',
  'forbids_facts',
  'source_category',
  'source_code_regex',
  'target_codes',
  'target_category',
  'remove_category',
  'skip_target_regex',
  'skip_reason',
  'qty_multiplier',
  'place',
  'line_note',
  'no_option_reason',
]

/** The rules that build alternative options (Quote 2, 3, ...), each shown as one readable sentence, with a form and a TEST button. */
export default function AgentVariantRules({
  disabled,
  otherTables,
  rows,
  slug,
  summaries,
  tableName,
  onRows,
}: Props) {
  const { t } = useLingui()
  const [editing, setEditing] = useState<{
    form: VariantForm
    index: number | null
  } | null>(null)
  const [local, setLocal] = useState<Record<number, string>>({})
  const [busy, setBusy] = useState(false)

  const blank = emptyRow(COLUMNS.map((name) => ({ name })))
  const sentence = (i: number) => local[i] ?? summaries[i] ?? ''

  const edit = async (index: number) => {
    setBusy(true)
    try {
      const out = await agentDataApi.variantRowPreview(slug, rows[index])
      setEditing({ form: out.form, index })
    } finally {
      setBusy(false)
    }
  }

  const apply = (row: Record<string, string>, summary: string) => {
    if (!editing) return
    if (editing.index === null) {
      onRows([...rows, { ...blank, ...row }])
      setLocal({ ...local, [rows.length]: summary })
    } else {
      onRows(
        rows.map((r, i) => (i === editing.index ? { ...blank, ...row } : r)),
      )
      setLocal({ ...local, [editing.index]: summary })
    }
  }

  const shiftLocal = (removed: number) => {
    const next: Record<number, string> = {}
    Object.entries(local).forEach(([k, v]) => {
      const n = Number(k)
      if (n < removed) next[n] = v
      else if (n > removed) next[n - 1] = v
    })
    setLocal(next)
  }

  return (
    <div className='space-y-3' data-testid='agent-variant-rules'>
      <p className='text-11 text-gray-9'>
        {t`Each rule builds an alternative option from the base quote. Add a rule with the form, then try it with TEST before you save.`}
      </p>
      {rows.length === 0 ? (
        <p className='text-12 text-gray-9'>{t`No rules yet.`}</p>
      ) : (
        <ol className='space-y-1.5'>
          {rows.map((r, i) => (
            <li
              className='flex items-start gap-2 rounded-lg border border-gray-3 px-2.5 py-1.5'
              data-testid={`variant-rule-${i}`}
              key={i}
            >
              <div className='min-w-0 flex-1'>
                <div className='text-11 font-medium text-gray-10'>
                  {r.key || t`(no id)`}
                </div>
                <div className='text-12 text-gray-12'>
                  {sentence(i) || t`Changed. Open it to see the sentence.`}
                </div>
              </div>
              <IconButton
                ariaLabel={t`Edit rule ${i + 1}`}
                color='gray'
                disabled={disabled || busy}
                icon='lucide:pencil'
                size='xs'
                tooltip={t`Edit`}
                variant='ghost'
                onClick={() => void edit(i)}
              />
              <IconButton
                ariaLabel={t`Duplicate rule ${i + 1}`}
                color='gray'
                disabled={disabled}
                icon='lucide:copy'
                size='xs'
                tooltip={t`Duplicate`}
                variant='ghost'
                onClick={() => {
                  onRows(duplicateRow(rows, i, ['key']))
                  setLocal({})
                }}
              />
              <IconButton
                ariaLabel={t`Delete rule ${i + 1}`}
                color='red'
                disabled={disabled}
                icon='lucide:trash-2'
                size='xs'
                tooltip={t`Delete`}
                variant='ghost'
                onClick={() => {
                  onRows(rows.filter((_, j) => j !== i))
                  shiftLocal(i)
                }}
              />
            </li>
          ))}
        </ol>
      )}
      <Button
        color='gray'
        data-testid='variant-add'
        disabled={disabled}
        icon='lucide:plus'
        label={t`Add an option rule`}
        size='xs'
        variant='outline'
        onClick={() => setEditing({ form: blankVariantForm(2), index: null })}
      />
      {editing ? (
        <AgentVariantRuleForm
          initial={editing.form}
          key={editing.index ?? 'new'}
          slug={slug}
          tables={otherTables}
          opened
          onApply={apply}
          onClose={() => setEditing(null)}
        />
      ) : null}
      <AgentVariantTest
        otherTables={otherTables}
        rows={rows}
        slug={slug}
        tableName={tableName}
      />
    </div>
  )
}
