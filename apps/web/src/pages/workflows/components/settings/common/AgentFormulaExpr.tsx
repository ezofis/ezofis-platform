import { useLingui } from '@lingui/react/macro'
import InputTextarea from '@/components/base/inputs/InputTextarea'
import { sandboxWords } from '../../../utils/agentToolsModel'

interface Props {
  label: string
  /** Names the expression may use, shown as chips that add the name to the text. */
  names: Array<{ hint: string; insert: string; name: string }>
  value: string
  description?: string
  minRows?: number
  testId?: string
  onChange: (value: string) => void
}

/** One formula expression: a text box with "insert a name" chips and a warning for anything outside the sandbox. */
export default function AgentFormulaExpr({
  description,
  label,
  minRows = 2,
  names,
  testId,
  value,
  onChange,
}: Props) {
  const { t } = useLingui()
  const refused = sandboxWords(value)
  const refusedWords = refused.join(', ')
  const add = (text: string) =>
    onChange(
      value && !/\s$|\($/.test(value) ? `${value} ${text}` : value + text,
    )
  return (
    <div className='space-y-1' data-testid={testId}>
      <InputTextarea
        description={description}
        label={label}
        minRows={minRows}
        value={value}
        onChange={onChange}
      />
      {names.length ? (
        <div className='flex flex-wrap items-center gap-1'>
          <span className='text-11 text-gray-9'>{t`Insert:`}</span>
          {names.map((n) => (
            <button
              className='rounded-md border border-gray-4 bg-surface px-1.5 py-0.5 font-mono text-11 text-gray-11 hover:bg-surface-hover'
              key={n.insert}
              title={n.hint}
              type='button'
              onClick={() => add(n.insert)}
            >
              {n.name}
            </button>
          ))}
        </div>
      ) : null}
      {refused.length ? (
        <p
          className='text-11 text-red-11'
          data-testid='formula-sandbox-warning'
        >
          {t`${refusedWords} is not allowed: formulas cannot read files, call the network or run code.`}
        </p>
      ) : null}
    </div>
  )
}
