import { useLingui } from '@lingui/react/macro'
import InputSegmentedControl from '@/components/base/inputs/InputSegmentedControl'

export type InitiateEntryMode = 'form' | 'upload'

interface Props {
  value: InitiateEntryMode
  onChange: (mode: InitiateEntryMode) => void
}

/**
 * New Submission for a Document & Form workflow with "Show form on initiate":
 * Upload (the document drop zone) or Use form (the workflow's form, as a Form
 * workflow shows it), side by side at the top of the page.
 */
const InitiateEntryChoice = ({ value, onChange }: Props) => {
  const { t } = useLingui()
  const options = [
    { icon: 'tabler:cloud-upload', id: 'upload', name: t`Upload` },
    { icon: 'lucide:file-pen-line', id: 'form', name: t`Use form` },
  ]

  return (
    <div className='animate-in fade-in slide-in-from-top-1 flex shrink-0 justify-center border-b border-gray-3 bg-surface-muted px-4 py-3 duration-300'>
      <InputSegmentedControl
        className='w-full max-w-sm'
        options={options}
        value={options.find((option) => option.id === value) || options[0]}
        onChange={(option) => onChange(option.id as InitiateEntryMode)}
      />
    </div>
  )
}

InitiateEntryChoice.displayName = 'InitiateEntryChoice'
export default InitiateEntryChoice
