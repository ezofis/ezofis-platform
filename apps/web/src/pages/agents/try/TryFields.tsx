import { useLingui } from '@lingui/react/macro'
import InputText from '@/components/base/inputs/InputText'
import { humanize } from '@/pages/requests/components/request/components/agent-result/agentResultModel'

/**
 * The agent's named input fields, all listed. The full tab stacks them. The
 * side panel stacks them one per row under a "N of M fields filled" line; the
 * panel scrolls when there are many.
 */
export default function TryFields({
  disabled,
  docked,
  names,
  values,
  onChange,
}: {
  disabled: boolean
  docked: boolean
  names: string[]
  values: Record<string, string>
  onChange: (name: string, value: string) => void
}) {
  const { t } = useLingui()

  if (!names.length) return null

  const inputs = names.map((name) => (
    <InputText
      disabled={disabled}
      key={name}
      label={humanize(name)}
      value={values[name] ?? ''}
      onChange={(v) => onChange(name, v)}
    />
  ))

  if (!docked) return <div className='space-y-3'>{inputs}</div>

  const total = names.length
  const filled = names.filter((n) => (values[n] ?? '').trim()).length

  return (
    <div className='space-y-2'>
      <span
        className='block text-12 leading-4 text-gray-10'
        data-testid='try-fields-count'
      >
        {t`${filled} of ${total} fields filled`}
      </span>
      <div className='space-y-3'>{inputs}</div>
    </div>
  )
}
