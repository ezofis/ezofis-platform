import { useLingui } from '@lingui/react/macro'
import type {
  CheckCondition,
  CheckField,
  CheckMeasure,
  CheckOperator,
} from '@/api/v6/agentChecks'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import InputNumber from '@/components/base/inputs/InputNumber'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputText from '@/components/base/inputs/InputText'
import {
  arrayPathOf,
  emptyCondition,
  emptyMeasure,
  innerFields,
  listText,
  parseList,
  parseScalar,
  pick,
  type RefOption,
} from '../../../utils/agentChecksModel'

interface CondProps {
  conditions: CheckCondition[]
  fields: CheckField[]
  operators: CheckOperator[]
  /** Fields the conditions can read (the answer and the current row). */
  options: Option[]
  testId: string
  onChange: (next: CheckCondition[]) => void
}

interface MeasureProps {
  /** Options for plain fields and for lists, from the scope. */
  fieldOptions: RefOption[]
  fields: CheckField[]
  kinds: string[]
  listOptions: RefOption[]
  measure: CheckMeasure
  operators: CheckOperator[]
  scope: string | null | undefined
  testId: string
  onChange: (next: CheckMeasure) => void
}

interface Option {
  id: string
  name: string
}

/** "field / is / value" rows, all of which must hold. */
export function ConditionList({
  conditions,
  operators,
  options,
  testId,
  onChange,
}: CondProps) {
  const { t } = useLingui()
  const opOptions = operators.map((o) => ({ id: o.id, name: o.label }))
  const patch = (i: number, change: Partial<CheckCondition>) =>
    onChange(conditions.map((c, j) => (j === i ? { ...c, ...change } : c)))
  return (
    <div className='space-y-1.5' data-testid={testId}>
      {conditions.map((c, i) => {
        const op = operators.find((o) => o.id === c.op)
        return (
          <div className='flex flex-wrap items-end gap-1.5' key={i}>
            <div className='min-w-32 flex-1'>
              <InputSelect
                options={options}
                placeholder={t`Field`}
                value={pick(options, c.field)}
                onChange={(v) => patch(i, { field: v ? String(v.id) : '' })}
              />
            </div>
            <div className='w-32'>
              <InputSelect
                options={opOptions}
                value={pick(opOptions, c.op)}
                onChange={(v) => patch(i, { op: v ? String(v.id) : 'eq' })}
              />
            </div>
            {op?.needs_value === false ? null : (
              <div className='min-w-24 flex-1'>
                <InputText
                  placeholder={op?.list ? t`value, value, ...` : t`value`}
                  value={op?.list ? listText(c.value) : String(c.value ?? '')}
                  onChange={(text) =>
                    patch(i, {
                      value: op?.list ? parseList(text) : parseScalar(text),
                    })
                  }
                />
              </div>
            )}
            <IconButton
              ariaLabel={t`Remove condition`}
              icon='lucide:x'
              size='sm'
              onClick={() => onChange(conditions.filter((_, j) => j !== i))}
            />
          </div>
        )
      })}
      <Button
        icon='lucide:plus'
        label={t`Add condition`}
        size='xs'
        variant='ghost'
        onClick={() => onChange([...conditions, emptyCondition()])}
      />
    </div>
  )
}

/** A number, a field, a count of rows or a sum of a field over rows (with an optional filter). */
export function MeasureEditor({
  fieldOptions,
  fields,
  kinds,
  listOptions,
  measure,
  operators,
  scope,
  testId,
  onChange,
}: MeasureProps) {
  const { t } = useLingui()
  const names: Record<string, string> = {
    count: t`Number of rows`,
    field: t`A field`,
    number: t`A number`,
    sum: t`Sum of a field over rows`,
  }
  const kindOptions = kinds.map((k) => ({ id: k, name: names[k] ?? k }))
  const arrayPath = arrayPathOf(fields, scope, measure.array)
  const inner = innerFields(fields, arrayPath).map((f) => ({
    id: f.relative,
    name: f.label,
  }))
  const each = innerFields(fields, arrayPath).map((f) => ({
    id: `each.${f.relative}`,
    name: f.label,
  }))
  return (
    <div
      className='space-y-1.5 rounded-lg border border-gray-3 p-2'
      data-testid={testId}
    >
      <InputSelect
        options={kindOptions}
        value={pick(kindOptions, measure.kind)}
        onChange={(v) =>
          v && onChange(emptyMeasure(v.id as CheckMeasure['kind']))
        }
      />
      {measure.kind === 'number' ? (
        <InputNumber
          value={measure.value ?? 0}
          onChange={(v) =>
            onChange({ ...measure, value: v === '' ? 0 : Number(v) })
          }
        />
      ) : null}
      {measure.kind === 'field' ? (
        <InputSelect
          options={fieldOptions}
          placeholder={t`Choose a field`}
          value={pick(fieldOptions, measure.field)}
          onChange={(v) =>
            onChange({ ...measure, field: v ? String(v.id) : '' })
          }
        />
      ) : null}
      {measure.kind === 'count' || measure.kind === 'sum' ? (
        <>
          <InputSelect
            options={listOptions}
            placeholder={t`Which rows (a list)`}
            value={pick(listOptions, measure.array)}
            onChange={(v) =>
              onChange({
                ...measure,
                array: v ? String(v.id) : '',
                field: undefined,
                where: [],
              })
            }
          />
          {measure.kind === 'sum' ? (
            <InputSelect
              options={inner}
              placeholder={t`Field to add up`}
              value={pick(inner, measure.field)}
              onChange={(v) =>
                onChange({ ...measure, field: v ? String(v.id) : '' })
              }
            />
          ) : null}
          <div className='text-11 text-gray-9'>{t`Only rows where (optional)`}</div>
          <ConditionList
            conditions={measure.where ?? []}
            fields={fields}
            operators={operators}
            options={each}
            testId={`${testId}-where`}
            onChange={(where) => onChange({ ...measure, where })}
          />
        </>
      ) : null}
    </div>
  )
}
