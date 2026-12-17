import { useLingui } from '@lingui/react/macro'
import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { agentDataApi } from '@/api/v6/agentData'
import { copyLookupToDynamic } from '@/api/v6/lookupToDynamic'
import Button from '@/components/base/button/Button'
import ConfirmDialog from '@/components/base/ConfirmDialog'

/** Replaces a Lookup of the agent with a Dynamic table holding the same rows. */
export default function TurnIntoDynamic({
  disabled,
  link,
  name,
  slug,
  onDone,
}: {
  disabled: boolean
  name: string
  slug: string
  /** Links the table, or with `reuse` renames its link now that the Lookup is gone. */
  link: (table: { id: string; name: string }, reuse?: boolean) => Promise<void>
  /** `kept` explains why the Lookup is still on the agent. */
  onDone: (kept: string) => void
}) {
  const { t } = useLingui()
  const client = useQueryClient()
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')

  const turn = async () => {
    setConfirm(false)
    setBusy(true)
    setProblem('')
    try {
      const lookup = await agentDataApi.getTable(slug, name)
      let added = { id: '', name }
      await copyLookupToDynamic(name, lookup, async (table) => {
        added = table
        await link(table)
      })
      void client.invalidateQueries({ queryKey: ['data-tables'] })
      let kept = ''
      try {
        await agentDataApi.deleteTable(slug, name, lookup.etag)
        // The Lookup's name is free now: the agent calls the table by it, as the instructions do.
        // If renaming fails the link keeps working under its first name.
        await link(added, true).catch(() => undefined)
      } catch {
        kept = t`The Dynamic table was added, but ${name} could not be removed because the agent still relies on it. Both are listed.`
      }
      onDone(kept)
    } catch (error) {
      const issues = (error as { issues?: { message: string }[] }).issues
      setProblem(
        issues?.map((i) => i.message).join(' ') ||
          (error as Error).message ||
          t`The table could not be added.`,
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className='space-y-1 border-t border-gray-3 pt-2'>
      <Button
        color='gray'
        data-testid='turn-into-dynamic'
        disabled={disabled}
        icon='lucide:refresh-cw'
        label={t`Turn into a Dynamic table`}
        loading={busy}
        size='sm'
        variant='ghost'
        onClick={() => setConfirm(true)}
      />
      {problem ? (
        <p className='text-12 text-red-10' role='alert'>
          {problem}
        </p>
      ) : null}
      <ConfirmDialog
        cancelLabel={t`Cancel`}
        confirmLabel={t`Turn into Dynamic`}
        description={t`The saved rows are copied to Settings > Tables, and the agent reads them there. A Dynamic table is searched by column values and words only: also-known-as columns and variant rules do not apply. Check any instruction that names ${name}.`}
        opened={confirm}
        title={t`Turn ${name} into a Dynamic table?`}
        onCancel={() => setConfirm(false)}
        onConfirm={() => void turn()}
      />
    </div>
  )
}
