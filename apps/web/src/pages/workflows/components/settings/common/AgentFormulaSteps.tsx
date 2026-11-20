import { useLingui } from '@lingui/react/macro'
import type {
  FormulaRule,
  FormulaStep,
  FormulaTool,
  TableHelp,
} from '@/api/v6/agentTools'
import Badge from '@/components/base/Badge'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputText from '@/components/base/inputs/InputText'
import {
  LIMITS,
  namesAt,
  newRule,
  newStep,
} from '../../../utils/agentToolsModel'
import AgentFormulaExpr from './AgentFormulaExpr'

interface Props {
  tables: TableHelp[]
  tool: FormulaTool
  onChange: (steps: FormulaStep[]) => void
}

interface RuleProps {
  index: number
  step: FormulaStep
  tool: FormulaTool
  onChange: (step: FormulaStep) => void
}

/** The steps of a formula tool, in order: a calculation, a table lookup, or a rule table. */
export default function AgentFormulaSteps({ tables, tool, onChange }: Props) {
  const { t } = useLingui()
  const set = (i: number, next: FormulaStep) =>
    onChange(tool.steps.map((s, j) => (j === i ? next : s)))
  const move = (i: number, by: number) => {
    const j = i + by
    if (j < 0 || j >= tool.steps.length) return
    const next = [...tool.steps]
    ;[next[i], next[j]] = [next[j], next[i]]
    onChange(next)
  }
  const kindLabel = (s: FormulaStep) =>
    s.kind === 'calc'
      ? t`Calculation`
      : s.kind === 'lookup'
        ? t`Table lookup`
        : t`Rule table`
  const full = tool.steps.length >= LIMITS.steps

  return (
    <div className='space-y-2' data-testid='formula-steps'>
      {tool.steps.length === 0 ? (
        <p className='text-11 text-gray-9'>{t`No steps. You can work the result out directly, or add steps first (a lookup, a rule table, a calculation).`}</p>
      ) : null}
      {tool.steps.map((s, i) => (
        <div
          className='space-y-2 rounded-lg border border-gray-3 bg-surface p-2.5'
          data-testid={`formula-step-${i}`}
          key={i}
        >
          <div className='flex items-end gap-2'>
            <div className='min-w-0 flex-1'>
              <InputText
                description={t`Later steps and the result use this name.`}
                label={t`Step name`}
                value={s.id}
                onChange={(id) => set(i, { ...s, id })}
              />
            </div>
            <Badge color='gray' label={kindLabel(s)} />
            <IconButton
              ariaLabel={t`Move up`}
              disabled={i === 0}
              icon='lucide:arrow-up'
              size='sm'
              onClick={() => move(i, -1)}
            />
            <IconButton
              ariaLabel={t`Move down`}
              disabled={i === tool.steps.length - 1}
              icon='lucide:arrow-down'
              size='sm'
              onClick={() => move(i, 1)}
            />
            <IconButton
              ariaLabel={t`Delete step`}
              icon='lucide:trash-2'
              size='sm'
              onClick={() => onChange(tool.steps.filter((_, j) => j !== i))}
            />
          </div>

          {s.kind === 'calc' ? (
            <AgentFormulaExpr
              description={t`For example: amount * 1.2, or amount > 1000 && category == "travel".`}
              label={t`Calculation`}
              names={namesAt(tool, i)}
              testId={`formula-step-${i}-expr`}
              value={s.expr ?? ''}
              onChange={(expr) => set(i, { ...s, expr })}
            />
          ) : null}

          {s.kind === 'lookup' ? (
            <div className='space-y-2'>
              <InputSelect
                label={t`Table`}
                options={tables.map((x) => ({ id: x.name, name: x.name }))}
                rightSectionIcon='lucide:chevrons-up-down'
                value={s.table ? { id: s.table, name: s.table } : null}
                onChange={(v) => set(i, { ...s, table: v ? String(v.id) : '' })}
              />
              {s.table ? (
                <p className='text-11 text-gray-9'>
                  {t`Key column:`}{' '}
                  {tables
                    .find((x) => x.name === s.table)
                    ?.key_columns.join(', ') || '-'}
                  {tables.find((x) => x.name === s.table)?.columns.length
                    ? ` · ${t`Columns:`} ${tables.find((x) => x.name === s.table)?.columns.join(', ')}`
                    : ''}
                </p>
              ) : null}
              <AgentFormulaExpr
                description={t`The value to look up, for example category. The step gives found (yes / no) and row (the columns).`}
                label={t`Look up the key`}
                names={namesAt(tool, i)}
                testId={`formula-step-${i}-key`}
                value={s.key ?? ''}
                onChange={(key) => set(i, { ...s, key })}
              />
            </div>
          ) : null}

          {s.kind === 'rules' ? (
            <RuleTable
              index={i}
              step={s}
              tool={tool}
              onChange={(next) => set(i, next)}
            />
          ) : null}
        </div>
      ))}
      <div className='flex flex-wrap gap-2'>
        <Button
          disabled={full}
          icon='lucide:plus'
          label={t`Add calculation`}
          size='sm'
          variant='outline'
          onClick={() => onChange([...tool.steps, newStep(tool, 'calc')])}
        />
        <Button
          disabled={full}
          label={t`Add table lookup`}
          size='sm'
          variant='outline'
          onClick={() => onChange([...tool.steps, newStep(tool, 'lookup')])}
        />
        <Button
          disabled={full}
          label={t`Add rule table`}
          size='sm'
          variant='outline'
          onClick={() => onChange([...tool.steps, newStep(tool, 'rules')])}
        />
      </div>
    </div>
  )
}

function RuleTable({ index, step, tool, onChange }: RuleProps) {
  const { t } = useLingui()
  const sid = step.id
  const rules = step.rules ?? []
  const setRule = (i: number, next: FormulaRule) =>
    onChange({ ...step, rules: rules.map((r, j) => (j === i ? next : r)) })
  const modes = [
    { id: 'first', name: t`First rule that matches` },
    { id: 'all', name: t`Every rule that matches` },
  ]
  const names = namesAt(tool, index)
  return (
    <div className='space-y-2'>
      <InputSelect
        description={t`First: stop at the first matching rule. Every: collect all that match.`}
        label={t`How to apply`}
        options={modes}
        rightSectionIcon='lucide:chevrons-up-down'
        value={modes.find((m) => m.id === (step.mode ?? 'first')) ?? null}
        onChange={(v) =>
          v && onChange({ ...step, mode: v.id as 'all' | 'first' })
        }
      />
      {rules.map((r, i) => (
        <div
          className='space-y-2 rounded-lg bg-gray-2 p-2'
          data-testid={`formula-step-${index}-rule-${i}`}
          key={i}
        >
          <div className='flex items-end gap-2'>
            <div className='flex-1'>
              <InputText
                label={t`Rule id`}
                value={r.id}
                onChange={(id) => setRule(i, { ...r, id })}
              />
            </div>
            <IconButton
              ariaLabel={t`Delete rule`}
              disabled={rules.length <= 1}
              icon='lucide:trash-2'
              size='sm'
              onClick={() =>
                onChange({ ...step, rules: rules.filter((_, j) => j !== i) })
              }
            />
          </div>
          <AgentFormulaExpr
            description={t`Leave empty for a rule that always applies.`}
            label={t`When`}
            minRows={1}
            names={names}
            value={r.when ?? ''}
            onChange={(when) => setRule(i, { ...r, when })}
          />
          {Object.entries(r.then).map(([k, v]) => (
            <div className='flex items-start gap-2' key={k}>
              <div className='w-1/3'>
                <InputText
                  label={t`Value name`}
                  value={k}
                  onChange={(nk) => {
                    const next: Record<string, string> = {}
                    Object.entries(r.then).forEach(
                      ([ok, ov]) => (next[ok === k ? nk : ok] = ov),
                    )
                    setRule(i, { ...r, then: next })
                  }}
                />
              </div>
              <div className='min-w-0 flex-1'>
                <AgentFormulaExpr
                  label={t`Gives`}
                  minRows={1}
                  names={names}
                  value={v}
                  onChange={(nv) =>
                    setRule(i, { ...r, then: { ...r.then, [k]: nv } })
                  }
                />
              </div>
            </div>
          ))}
          <Button
            label={t`Add a value`}
            size='xs'
            variant='ghost'
            onClick={() => {
              let n = Object.keys(r.then).length + 1
              while (`value${n}` in r.then) n += 1
              setRule(i, { ...r, then: { ...r.then, [`value${n}`]: '' } })
            }}
          />
        </div>
      ))}
      <Button
        disabled={rules.length >= LIMITS.rules}
        icon='lucide:plus'
        label={t`Add rule`}
        size='xs'
        variant='outline'
        onClick={() => onChange({ ...step, rules: [...rules, newRule(step)] })}
      />
      <p className='text-11 text-gray-9'>
        {step.mode === 'all'
          ? t`Read the result as ${sid}.matched, ${sid}.count and ${sid}.rules.`
          : t`Read the result as ${sid}.matched, ${sid}.rule and ${sid}.values.name.`}
      </p>
    </div>
  )
}
