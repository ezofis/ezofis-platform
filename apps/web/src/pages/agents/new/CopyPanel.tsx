import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import Alert from '@/components/base/Alert'
import Button from '@/components/base/button/Button'
import InputText from '@/components/base/inputs/InputText'

interface Props {
  /** A free name the server offered because the template's name is taken. */
  freeName: null | string
  pending: boolean
  templateName: string
  viewOnly?: boolean
  onCancel: () => void
  onCreate: (name: string) => void
  onCreateAs: (slug: string) => void
}

/**
 * The open template card's "make my copy" panel. It keeps the name being typed
 * to itself, so typing does not redraw every card in the gallery.
 */
const CopyPanel = ({
  freeName,
  pending,
  templateName,
  viewOnly,
  onCancel,
  onCreate,
  onCreateAs,
}: Props) => {
  const { t } = useLingui()
  const [name, setName] = useState(templateName)
  return (
    <div className='animate-in fade-in space-y-3 border-t border-gray-3 bg-gray-1 p-5 duration-200'>
      <p className='text-12 text-gray-11'>
        {t`This adds a copy to your account, with its sample rules, tables and test cases. It starts as a draft: nothing runs in your workflows until you publish it.`}
      </p>
      <InputText
        label={t`Name of your copy`}
        value={name}
        autoFocus
        onChange={setName}
      />
      {freeName && (
        <div className='space-y-2'>
          <Alert
            text={t`You already have an agent with this name. We never overwrite it. You can make the copy under the name ${freeName} instead.`}
            variant='primary'
          />
          <Button
            label={t`Create it as ${freeName}`}
            loading={pending}
            size='sm'
            onClick={() => onCreateAs(freeName)}
          />
        </div>
      )}
      <div className='flex justify-end gap-2'>
        <Button
          color='gray'
          label={t`Cancel`}
          size='sm'
          variant='outline'
          onClick={onCancel}
        />
        <Button
          data-view-only={viewOnly || undefined}
          disabled={viewOnly || !name.trim()}
          label={t`Create my copy`}
          loading={pending}
          size='sm'
          onClick={() => onCreate(name)}
        />
      </div>
    </div>
  )
}

CopyPanel.displayName = 'CopyPanel'
export default CopyPanel
