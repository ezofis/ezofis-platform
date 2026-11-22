import { useLingui } from '@lingui/react/macro'
import type { FormulaInput, ValueType } from '@/api/v6/agentTools'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputSwitch from '@/components/base/inputs/InputSwitch'
import InputText from '@/components/base/inputs/InputText'
import {
  HTTP_LIMITS,
  newToolInput,
} from '../../../utils/agentConnectorToolsModel'
import { TYPE_LABELS } from '../../../utils/agentToolsModel'

interface Props {
  inputs: FormulaInput[]
  onChange: (inputs: FormulaInput[]) => void
}

const TYPES: ValueType[] = ['string', 'number', 'integer', 'boolean']

/** The values the agent hands to a web-service or agent tool: name, type, a hint for the agent, required or a default. */
export default function AgentToolInputs({ inputs, onChange }: Props) {
  const { t } = useLingui()
  const options = TYPES.map((v) => ({ id: v, name: TYPE_LABELS[v] }))
  const set = (i: number, p: Partial<FormulaInput>) =>
    onChange(inputs.map((x, j) => (j === i ? { ...x, ...p } : x)))
  return (
    <section className='space-y-2' data-testid='connector-inputs'>
      <div className='text-13 font-medium text-gray-12'>{t`What the agent hands over`}</div>
      {inputs.map((i, k) => (
        <div
          className='flex flex-wrap items-end gap-2 rounded-lg border border-gray-3 p-2'
          key={k}
        >
          <div className='w-36'>
            <InputText
              label={t`Name`}
              value={i.name}
              onChange={(name) => set(k, { name })}
            />
          </div>
          <div className='w-36'>
            <InputSelect
              label={t`Type`}
              options={options}
              rightSectionIcon='lucide:chevrons-up-down'
              value={options.find((o) => o.id === i.type) ?? null}
              onChange={(v) => v && set(k, { type: v.id as ValueType })}
            />
          </div>
          <div className='min-w-40 flex-1'>
            <InputText
              label={t`Description`}
              value={i.description ?? ''}
              onChange={(description) => set(k, { description })}
            />
          </div>
          <div className='flex items-center gap-1.5 pb-1 text-11 text-gray-10'>
            <InputSwitch
              checked={i.required !== false}
              onChange={(c) =>
                set(k, { default: c ? undefined : i.default, required: c })
              }
            />
            {t`Required`}
          </div>
          {i.required === false ? (
            <div className='w-28'>
              <InputText
                label={t`Default`}
                value={i.default === undefined ? '' : String(i.default)}
                onChange={(d) => set(k, { default: d })}
              />
            </div>
          ) : null}
          <IconButton
            ariaLabel={t`Delete input`}
            icon='lucide:trash-2'
            size='sm'
            onClick={() => onChange(inputs.filter((_, j) => j !== k))}
          />
        </div>
      ))}
      <Button
        disabled={inputs.length >= HTTP_LIMITS.inputs}
        icon='lucide:plus'
        label={t`Add input`}
        size='sm'
        variant='outline'
        onClick={() => onChange([...inputs, newToolInput({ inputs })])}
      />
    </section>
  )
}
