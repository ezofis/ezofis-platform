import { useLingui } from '@lingui/react/macro'
import { useEffect, useState } from 'react'
import {
  agentChecksApi,
  type CheckBuilder,
  type CheckCompileResult,
  type CheckMeasure,
  type ChecksEditorData,
  type CheckTemplate,
} from '@/api/v6/agentChecks'
import InputNumber from '@/components/base/inputs/InputNumber'
import InputSegmentedControl from '@/components/base/inputs/InputSegmentedControl'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputSwitch from '@/components/base/inputs/InputSwitch'
import InputText from '@/components/base/inputs/InputText'
import {
  arrayPathOf,
  innerFields,
  listText,
  newBuilder,
  parseList,
  pick,
  refOptions,
  scopeOptions,
} from '../../../utils/agentChecksModel'
import { ConditionList, MeasureEditor } from './AgentCheckParts'

interface Props {
  builder: CheckBuilder
  editor: ChecksEditorData
  slug: string
  onChange: (next: CheckBuilder) => void
}

/** A comma-separated list. It keeps what is typed, so a space or a comma does not vanish before the next word. */
function ListInput({
  description,
  label,
  value,
  onChange,
}: {
  description: string
  label: string
  value: unknown
  onChange: (next: Array<number | string>) => void
}) {
  const [text, setText] = useState(() => listText(value))
  return (
    <InputText
      description={description}
      label={label}
      value={text}
      onChange={(next) => {
        setText(next)
        onChange(parseList(next))
      }}
    />
  )
}

/** The plain-language form of one check: rows it looks at, an optional "only when", and the template's parts. No CEL is shown. */
export default function AgentCheckBuilder({
  builder,
  editor,
  slug,
  onChange,
}: Props) {
  const { t } = useLingui()
  const { fields, operators, tables, templates } = editor
  const template = templates.find((x) => x.id === builder.template)
  const scope = builder.scope?.path ?? null
  const scopes = scopeOptions(fields)
  const plain = refOptions(fields, scope)
  const lists = refOptions(fields, scope, true)
  const [preview, setPreview] = useState<CheckCompileResult | null>(null)

  useEffect(() => {
    const timer = setTimeout(() => {
      agentChecksApi
        .compile(slug, builder)
        .then(setPreview)
        .catch(() => setPreview(null))
    }, 400)
    return () => clearTimeout(timer)
  }, [builder, slug])

  const setParam = (name: string, value: unknown) =>
    onChange({ ...builder, params: { ...builder.params, [name]: value } })
  const setScope = (path: string | null) =>
    onChange({
      ...builder,
      scope: path
        ? { path, quantifier: builder.scope?.quantifier ?? 'every' }
        : null,
    })
  const templateOptions = templates.map((x) => ({ id: x.id, name: x.title }))
  const tableOptions = tables.map((x) => ({ id: x, name: x }))
  const quant = [
    { id: 'every', name: t`Every row` },
    { id: 'any', name: t`Any row` },
  ]

  const param = (p: CheckTemplate['params'][number]) => {
    const value = builder.params[p.name]
    const label = p.name.replace(/_/g, ' ')
    switch (p.type) {
      case 'field': {
        const options = p.lists || p.name === 'array' ? lists : plain
        return (
          <InputSelect
            label={label}
            options={options}
            placeholder={t`Choose a field`}
            value={pick(options, String(value ?? ''))}
            onChange={(v) => setParam(p.name, v ? String(v.id) : '')}
          />
        )
      }
      case 'table':
        return (
          <InputSelect
            label={label}
            options={tableOptions}
            placeholder={t`Choose a table`}
            value={pick(tableOptions, String(value ?? ''))}
            onChange={(v) => setParam(p.name, v ? String(v.id) : '')}
          />
        )
      case 'list':
        return (
          <ListInput
            description={t`Separate values with commas.`}
            key={`${builder.template}.${p.name}`}
            label={label}
            value={value}
            onChange={(next) => setParam(p.name, next)}
          />
        )
      case 'number':
        return (
          <InputNumber
            label={label}
            value={typeof value === 'number' ? value : 0}
            onChange={(v) => setParam(p.name, v === '' ? 0 : Number(v))}
          />
        )
      case 'bool':
        return (
          <InputSwitch
            checked={value === true}
            label={label}
            onChange={(c) => setParam(p.name, c)}
          />
        )
      case 'choice': {
        const opts = (p.choices ?? []).map((c) => ({ id: c, name: c }))
        return (
          <InputSelect
            label={label}
            options={opts}
            value={pick(opts, String(value ?? p.default ?? ''))}
            onChange={(v) => v && setParam(p.name, String(v.id))}
          />
        )
      }
      case 'measure':
        return (
          <div className='space-y-1'>
            <div className='text-12 font-medium text-gray-12'>{label}</div>
            <MeasureEditor
              fieldOptions={plain}
              fields={fields}
              kinds={p.kinds ?? ['count', 'sum', 'field', 'number']}
              listOptions={lists}
              measure={(value as CheckMeasure) ?? { kind: 'count' }}
              operators={operators}
              scope={scope}
              testId={`agent-check-measure-${p.name}`}
              onChange={(m) => setParam(p.name, m)}
            />
          </div>
        )
      default: {
        // text: the category field of "none of a category" is picked from the chosen list
        const listPath =
          p.name === 'field'
            ? arrayPathOf(fields, scope, String(builder.params.array ?? ''))
            : undefined
        if (listPath) {
          const opts = innerFields(fields, listPath).map((f) => ({
            id: f.relative,
            name: f.label,
          }))
          return (
            <InputSelect
              label={label}
              options={opts}
              value={pick(opts, String(value ?? ''))}
              onChange={(v) => setParam(p.name, v ? String(v.id) : '')}
            />
          )
        }
        return (
          <InputText
            label={label}
            value={String(value ?? '')}
            onChange={(x) => setParam(p.name, x)}
          />
        )
      }
    }
  }

  return (
    <div className='space-y-3' data-testid='agent-check-builder'>
      <InputSelect
        label={t`Kind of check`}
        options={templateOptions}
        value={pick(templateOptions, builder.template)}
        onChange={(v) => {
          const next = templates.find((x) => x.id === v?.id)
          if (next)
            onChange({
              ...newBuilder(next),
              scope: builder.scope,
              when: builder.when?.length ? builder.when : newBuilder(next).when,
            })
        }}
      />
      <div className='space-y-1.5'>
        <InputSelect
          description={t`Leave empty to check the answer as a whole.`}
          label={t`Look at each row of`}
          options={scopes}
          value={pick(scopes, scope ?? undefined)}
          clearable
          onChange={(v) => setScope(v ? String(v.id) : null)}
        />
        {scope ? (
          <InputSegmentedControl
            options={quant}
            value={
              quant.find(
                (q) => q.id === (builder.scope?.quantifier ?? 'every'),
              ) ?? quant[0]
            }
            onChange={(v) =>
              onChange({
                ...builder,
                scope: { path: scope, quantifier: v.id as 'any' | 'every' },
              })
            }
          />
        ) : null}
      </div>
      <div className='space-y-1.5'>
        <div className='text-12 font-medium text-gray-12'>
          {template?.needs_when ? t`When` : t`Only when (optional)`}
        </div>
        <ConditionList
          conditions={builder.when ?? []}
          fields={fields}
          operators={operators}
          options={plain}
          testId='agent-check-when'
          onChange={(when) => onChange({ ...builder, when })}
        />
      </div>
      {template?.params.map((p) => (
        <div data-testid={`agent-check-param-${p.name}`} key={p.name}>
          {param(p)}
        </div>
      ))}
      <div
        className='rounded-lg bg-gray-2 px-3 py-2 text-12 text-gray-11'
        data-testid='agent-check-preview'
      >
        {preview?.ok
          ? preview.summary
          : preview?.issues?.length
            ? preview.issues.map((i) => i.message).join(' ')
            : t`Fill in the parts above to see what this check says.`}
      </div>
    </div>
  )
}
