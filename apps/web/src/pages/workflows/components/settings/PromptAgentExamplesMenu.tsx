import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import Button from '@/components/base/button/Button'
import ConfirmDialog from '@/components/base/ConfirmDialog'
import Menu from '@/components/base/menu/Menu'
import MenuItem from '@/components/base/menu/MenuItem'
import type { PromptAgentExampleId } from './promptAgentExamples'

/** "Examples": ready-made prompts for the prompt box. Asks first when a prompt would be replaced. */
export default function PromptAgentExamplesMenu({
  disabled,
  replaces,
  onPick,
}: {
  disabled: boolean
  /** The prompt box has text that would be lost. */
  replaces: boolean
  onPick: (id: PromptAgentExampleId) => void
}) {
  const { t } = useLingui()
  const [asking, setAsking] = useState<null | PromptAgentExampleId>(null)
  const examples: { id: PromptAgentExampleId; label: string }[] = [
    { id: 'invoice', label: t`Invoice fields` },
    { id: 'purchase_order', label: t`Purchase order fields` },
    { id: 'contract', label: t`Contract summary` },
    { id: 'email_reply', label: t`Email reply` },
  ]

  return (
    <>
      <Menu
        position='bottom-end'
        width={200}
        target={
          <Button
            color='gray'
            disabled={disabled}
            label={t`Examples`}
            size='sm'
            variant='outline'
          />
        }
      >
        {examples.map(({ id, label }) => (
          <MenuItem
            key={id}
            label={label}
            onClick={() => (replaces ? setAsking(id) : onPick(id))}
          />
        ))}
      </Menu>
      <ConfirmDialog
        cancelLabel={t`Keep my prompt`}
        confirmLabel={t`Replace`}
        description={t`The example takes the place of the text in the prompt box.`}
        opened={asking !== null}
        title={t`Replace your prompt?`}
        onCancel={() => setAsking(null)}
        onConfirm={() => {
          if (asking) onPick(asking)
          setAsking(null)
        }}
      />
    </>
  )
}
