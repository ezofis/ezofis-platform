import { useLingui } from '@lingui/react/macro'
import Button from '@/components/base/button/Button'

export type InitiateEntryMode = 'form' | 'upload'

interface Props {
  onBackToUpload: () => void
}

/**
 * New Submission for a Document & Form workflow with "Show form on initiate":
 * the upload page offers the e-form next to the drop zone. Once the user picks
 * the e-form, this slim bar takes them back to uploading a document.
 */
const InitiateEntryChoice = ({ onBackToUpload }: Props) => {
  const { t } = useLingui()

  return (
    <div className='animate-in fade-in slide-in-from-top-1 flex shrink-0 items-center border-b border-gray-3 bg-surface-muted px-4 py-2 duration-300'>
      <Button
        color='gray'
        icon='tabler:cloud-upload'
        label={t`Upload a document instead`}
        size='sm'
        variant='ghost'
        onClick={onBackToUpload}
      />
    </div>
  )
}

InitiateEntryChoice.displayName = 'InitiateEntryChoice'
export default InitiateEntryChoice
