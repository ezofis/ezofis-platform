import type { Node } from '@xyflow/react'
import { useLingui } from '@lingui/react/macro'
import { useReactFlow } from '@xyflow/react'
import type { Option } from '@/types/option'
import InputCheckbox from '@/components/base/inputs/InputCheckbox'
import OptionChipPicker from '../common/OptionChipPicker'
import useUserOptions from './useUserOptions'

/**
 * The other ways to start an Email workflow, uploading a file or connecting one's own mailbox, and the one list of
 * people for both. Saved on the start step as `uploadAccess` ('all', 'selected' or 'none'; unset means all) and
 * `mailboxAccess` ('all', 'selected' or 'off'; unset means off), with the picked people as its users.
 */
export default function EmailStartAccessCard({ node }: { node: Node }) {
  const { t } = useLingui()
  const { setNodes } = useReactFlow()
  const data = node.data as {
    mailboxAccess?: string
    selectedUsers?: (Option | string)[]
    uploadAccess?: string
  }
  // Unset stays allowed, so workflows saved before this choice keep working.
  const upload = data.uploadAccess !== 'none'
  const mailbox =
    data.mailboxAccess === 'all' || data.mailboxAccess === 'selected'
  const selected =
    data.uploadAccess === 'selected' || data.mailboxAccess === 'selected'
  const { namesFor, options } = useUserOptions()
  const chosen = namesFor(selected ? data.selectedUsers : [])

  const save = (next: {
    mailbox?: boolean
    selected?: boolean
    upload?: boolean
    users?: Option[]
  }) => {
    const useUpload = next.upload ?? upload
    const useMailbox = next.mailbox ?? mailbox
    // With both off there is nobody to pick: start again from "All users".
    const pick = (useUpload || useMailbox) && (next.selected ?? selected)
    const who = pick ? 'selected' : 'all'
    setNodes((nodes) =>
      nodes.map((n) =>
        n.id === node.id
          ? {
              ...n,
              data: {
                ...n.data,
                mailboxAccess: useMailbox ? who : 'off',
                selectedUsers: pick ? (next.users ?? chosen) : [],
                uploadAccess: useUpload ? who : 'none',
              },
            }
          : n,
      ),
    )
  }

  return (
    // Under a divider and unboxed, so it does not read as a third choice beside the two above.
    <div className='mt-1 flex flex-col gap-2.5 border-t border-gray-3 pt-3'>
      <InputCheckbox
        checked={upload}
        description={t`A document or .eml file can start a request too.`}
        label={t`Also allow starting by upload`}
        onChange={(checked) => save({ upload: checked })}
      />
      <InputCheckbox
        checked={mailbox}
        description={t`They connect it from the request page. Your "which emails" rules below apply to it too.`}
        label={t`Let users connect their own mailbox`}
        onChange={(checked) => save({ mailbox: checked })}
      />
      {(upload || mailbox) && (
        <div className='animate-in fade-in flex flex-col gap-2 duration-150'>
          <span className='text-13 font-medium text-gray-12'>
            {t`Who can use these?`}
          </span>
          {/* The same people picker as on a Human task step. */}
          <OptionChipPicker
            addLabel={t`+ Add person`}
            allLabel={t`All users`}
            allSelected={!selected}
            icon='lucide:user'
            options={options}
            value={chosen}
            onAllChange={(all) => save({ selected: !all, users: [] })}
            onChange={(users) => save({ selected: true, users })}
          />
          {selected && chosen.length === 0 && (
            <p className='text-12 text-orange-11'>
              {t`Nobody can use these yet. Add at least one person.`}
            </p>
          )}
        </div>
      )}
    </div>
  )
}
