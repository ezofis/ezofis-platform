import { useLingui } from '@lingui/react/macro'
import type { Option } from '@/types/option'
import InputRadioCard from '@/components/base/inputs/InputRadioCard'
import InputSelect from '@/components/base/inputs/InputSelect'
import type { HumanTaskSectionProps } from './GeneralTab'
import PlainWords from '../../panel-shell/PlainWords'

/**
 * "When more than one person gets it" in the tabbed panel. Same data as
 * Multi-Approver Logic: partialApprove (ALL / ANY) and fullApprovalAction.
 */
export default function ApprovalRuleCards({
  nodeData,
  updateNodeData,
}: HumanTaskSectionProps) {
  const { t } = useLingui()
  const mode = nodeData.partialApprove === 'ANY' ? 'ANY' : 'ALL'
  const fallbackOptions: Option[] = [
    { id: 'APPROVE', name: 'Approve' },
    { id: 'REJECT', name: 'Reject' },
  ]
  const fallback =
    fallbackOptions.find((o) => o.id === nodeData.fullApprovalAction) || null

  const modes = [
    {
      description: t`The request moves on once all of them approve.`,
      id: 'ALL',
      label: t`Everyone must approve`,
    },
    {
      description: t`The first person to act decides for everyone.`,
      id: 'ANY',
      label: t`Any one of them`,
    },
  ] as const

  return (
    <div className='flex flex-col gap-3'>
      <div className='grid grid-cols-1 gap-2 sm:grid-cols-2' role='radiogroup'>
        {modes.map((m) => (
          <InputRadioCard
            checked={mode === m.id}
            className='p-3 transition-all duration-200 hover:border-primary-5 active:scale-[0.99]'
            description={m.description}
            key={m.id}
            label={m.label}
            size='sm'
            value={m.id}
            onClick={() => updateNodeData('partialApprove', m.id)}
          />
        ))}
      </div>
      <InputSelect
        className='bg-surface'
        label={t`Full approval fallback action`}
        options={fallbackOptions}
        value={fallback}
        onChange={(val) => updateNodeData('fullApprovalAction', val?.id ?? '')}
      />
      <PlainWords>
        {mode === 'ALL'
          ? t`When several people get this task, all of them must approve.`
          : t`When several people get this task, the first one to act decides.`}
      </PlainWords>
    </div>
  )
}
