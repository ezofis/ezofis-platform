import IconButton from '@/components/base/button/IconButton'
import Icon from '@/components/base/icon/Icon'
import InputSegmentedControl from '@/components/base/inputs/InputSegmentedControl'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputSelectMultiple from '@/components/base/inputs/InputSelectMultiple'
import InputText from '@/components/base/inputs/InputText'
import SettingSwitchRow from '@/components/base/inputs/SettingSwitchRow'
import { generateId } from '@/pages/form-builder/store/formStore'
import type { Option } from '@/types/option'

// The Rules tab of the new field panel, as in the design: one list of
// "WHEN the answer is X, THEN show / make required / lock these fields".
// Each rule is saved in the list the old panel uses for its action
// (enableSettings, mandatorySettings, readonlySettings), so both panels
// read and write the same rules.

type Action = 'lock' | 'require' | 'show'

interface Rule {
  controls?: string[]
  id?: string
  notEqual?: boolean
  value?: string
}

export interface FieldRules {
  enableSettings?: Rule[]
  mandatorySettings?: Rule[]
  readonlySettings?: Rule[]
}

const KEY: Record<Action, keyof FieldRules> = {
  lock: 'readonlySettings',
  require: 'mandatorySettings',
  show: 'enableSettings',
}

const ACTIONS = [
  { id: 'show', name: 'Show' },
  { id: 'require', name: 'Make required' },
  { id: 'lock', name: 'Lock' },
]

interface Props {
  fieldLabel: string
  /** Fields and panels a Make required or Lock rule can point at. */
  lockTargets: Option[]
  rules: FieldRules
  /** Fields and panels a Show rule can point at. */
  showTargets: Option[]
  /** The answers this field can have; empty for a typed answer. */
  valueOptions: Option[]
  onChange: (patch: FieldRules) => void
}

export default function FieldRulesList({
  fieldLabel,
  lockTargets,
  rules,
  showTargets,
  valueOptions,
  onChange,
}: Props) {
  const rows = (['show', 'require', 'lock'] as Action[]).flatMap((action) =>
    (rules[KEY[action]] || []).map((rule, index) => ({ action, index, rule })),
  )

  const listOf = (action: Action) => [...(rules[KEY[action]] || [])]

  const update = (action: Action, index: number, patch: Partial<Rule>) => {
    const list = listOf(action)
    list[index] = { ...list[index], ...patch }
    onChange({ [KEY[action]]: list })
  }

  const remove = (action: Action, index: number) =>
    onChange({ [KEY[action]]: listOf(action).filter((_, i) => i !== index) })

  // A rule that changes action moves to that action's list.
  const move = (from: Action, index: number, to: Action) => {
    if (from === to) return
    const rule = listOf(from)[index]
    const { notEqual, ...rest } = rule
    onChange({
      [KEY[from]]: listOf(from).filter((_, i) => i !== index),
      [KEY[to]]: [
        ...listOf(to),
        to === 'lock' ? { ...rest, notEqual: notEqual ?? false } : rest,
      ],
    })
  }

  const add = () =>
    onChange({
      enableSettings: [
        ...listOf('show'),
        { controls: [], id: generateId(), value: '' },
      ],
    })

  return (
    <div className='mx-3.5 flex flex-col gap-3'>
      <p className='text-12 text-gray-10'>
        When people answer {fieldLabel || 'this field'}, change other fields.
        Try it in Preview.
      </p>

      {rows.length === 0 && (
        <div className='rounded-xl border border-dashed border-gray-4 bg-surface px-3 py-4 text-center text-12 text-gray-9'>
          No rules yet.
        </div>
      )}

      {rows.map(({ action, index, rule }) => {
        const targets = action === 'show' ? showTargets : lockTargets
        const value = rule.value || ''
        const options =
          value && !valueOptions.some((o) => o.id === value)
            ? [...valueOptions, { id: value, name: value }]
            : valueOptions
        return (
          <section
            className='flex flex-col gap-2.5 rounded-xl border border-gray-3 bg-surface px-3.5 py-3'
            key={`${action}-${rule.id || index}`}
          >
            <div className='flex items-center gap-2'>
              <span className='rounded bg-primary-2 px-1.5 py-0.5 text-[10px] font-bold tracking-wider text-primary-11'>
                WHEN
              </span>
              <span className='text-12 text-gray-10'>
                {action === 'lock' && rule.notEqual
                  ? 'answer is not'
                  : 'answer is'}
              </span>
              <div className='min-w-0 flex-1'>
                {valueOptions.length > 0 ? (
                  <InputSelect
                    creatable
                    options={options}
                    placeholder='Choose a value'
                    searchable
                    value={value ? { id: value, name: value } : null}
                    onChange={(val) =>
                      update(action, index, {
                        value: String(val?.id || val?.name || ''),
                      })
                    }
                  />
                ) : (
                  <InputText
                    placeholder='Value'
                    value={value}
                    onChange={(val: string) =>
                      update(action, index, { value: val })
                    }
                  />
                )}
              </div>
              <IconButton
                ariaLabel='Delete rule'
                color='gray'
                icon='lucide:x'
                size='sm'
                variant='ghost'
                onClick={() => remove(action, index)}
              />
            </div>

            <InputSegmentedControl
              options={ACTIONS}
              value={ACTIONS.find((a) => a.id === action) || ACTIONS[0]}
              variant='compact'
              onChange={(val) => move(action, index, val.id as Action)}
            />

            <div className='flex flex-col gap-1.5'>
              <span className='text-12 font-medium text-gray-11'>
                {action === 'show'
                  ? 'Fields or panels to show'
                  : action === 'require'
                    ? 'Fields or panels to make required'
                    : 'Fields or panels to lock'}
              </span>
              <InputSelectMultiple
                options={targets}
                placeholder='Choose fields or panels'
                searchable
                value={targets.filter((o) =>
                  (rule.controls || []).includes(String(o.id)),
                )}
                onChange={(vals) =>
                  update(action, index, {
                    controls: vals.map((v) => String(v.id)),
                  })
                }
              />
            </div>

            {action === 'lock' && (
              <SettingSwitchRow
                checked={rule.notEqual || false}
                help='Lock these fields unless this field has the value above.'
                title='Lock when the value does not match'
                onChange={(checked) =>
                  update(action, index, { notEqual: checked })
                }
              />
            )}
          </section>
        )
      })}

      <button
        className='flex items-center gap-1.5 self-start rounded-lg px-1 py-1 text-13 font-semibold text-primary-9 hover:text-primary-10'
        type='button'
        onClick={add}
      >
        <Icon height={14} name='lucide:plus' width={14} />
        Add rule
      </button>
    </div>
  )
}
