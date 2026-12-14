import { useLingui } from '@lingui/react/macro'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useState } from 'react'
import {
  archiveAgent,
  deleteAgent,
  exportAgentDefinition,
  isInUseError,
  lifecycleErrorText,
  updateAgent,
} from '@/api/v6/agentLifecycle'
import Button from '@/components/base/button/Button'
import InputText from '@/components/base/inputs/InputText'
import InputTextarea from '@/components/base/inputs/InputTextarea'
import ImportNewVersion from './ImportNewVersion'
import { overviewSection } from './sectionStyle'

const manageHeading = 'text-14 font-semibold text-gray-13'
const manageButton = 'rounded-lg px-3 text-12 font-semibold'
const manageGray = `${manageButton} border-gray-5 text-gray-13`

type Open = 'archive' | 'delete' | 'import' | 'rename' | null

interface Props {
  /** Never published and never run: the server allows a delete (it says so if not). */
  canDeleteForGood: boolean
  name: string
  purpose: string
  slug: string
  can: (action: string) => boolean
}

/**
 * "Manage this agent" (design 4: rename, purpose, export, archive, delete).
 * Every action is one call of the lifecycle API; confirmations expand in
 * place (no dialogs), and the server's own sentence is shown on a refusal.
 */
export default function ManageAgent({
  can,
  canDeleteForGood,
  name,
  purpose,
  slug,
}: Props) {
  const { t } = useLingui()
  const client = useQueryClient()
  const navigate = useNavigate()
  const [open, setOpen] = useState<Open>(null)
  const [newName, setNewName] = useState(name)
  const [newPurpose, setNewPurpose] = useState(purpose)
  const [inUse, setInUse] = useState(false)
  const [error, setError] = useState('')

  const refreshList = () =>
    client.invalidateQueries({ queryKey: ['agents-overview'] })
  const close = () => {
    setOpen(null)
    setError('')
    setInUse(false)
  }

  const rename = useMutation({
    mutationFn: () =>
      updateAgent(slug, { name: newName.trim(), purpose: newPurpose.trim() }),
    onError: (e) => setError(lifecycleErrorText(e, t`It was not saved.`)),
    onSuccess: async () => {
      await refreshList()
      close()
    },
  })
  const archive = useMutation({
    mutationFn: () => archiveAgent(slug, inUse),
    onError: (e) => {
      if (isInUseError(e)) setInUse(true)
      else setError(lifecycleErrorText(e, t`It was not archived.`))
    },
    onSuccess: async () => {
      await refreshList()
      void navigate({ to: '/agents' })
    },
  })
  const remove = useMutation({
    mutationFn: () => deleteAgent(slug),
    onError: (e) => setError(lifecycleErrorText(e, t`It was not deleted.`)),
    onSuccess: async () => {
      await refreshList()
      void navigate({ to: '/agents' })
    },
  })
  const download = useMutation({
    mutationFn: () => exportAgentDefinition(slug),
    onError: (e) =>
      setError(lifecycleErrorText(e, t`It could not be exported.`)),
    onSuccess: ({ content, filename }) => {
      const url = URL.createObjectURL(
        new Blob([content], { type: 'text/yaml' }),
      )
      const a = document.createElement('a')
      a.href = url
      a.download = filename
      a.click()
      URL.revokeObjectURL(url)
    },
  })

  const canEdit = can('edit')
  const canExport = can('export')
  const canDelete = can('delete')
  if (!canEdit && !canExport && !canDelete) return null

  return (
    <section className={overviewSection} data-testid='agent-manage'>
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <h3 className={manageHeading}>{t`Manage this agent`}</h3>
        <div className='flex flex-wrap gap-2'>
          {canEdit ? (
            <Button
              className={manageGray}
              color='gray'
              label={t`Rename`}
              size='sm'
              variant='outline'
              onClick={() => {
                setNewName(name)
                setNewPurpose(purpose)
                setOpen(open === 'rename' ? null : 'rename')
              }}
            />
          ) : null}
          {canEdit ? (
            <Button
              className={manageGray}
              color='gray'
              data-testid='agent-manage-import-open'
              label={t`Import a new version`}
              size='sm'
              variant='outline'
              onClick={() => setOpen(open === 'import' ? null : 'import')}
            />
          ) : null}
          {canExport ? (
            <Button
              className={manageGray}
              color='gray'
              label={t`Export`}
              loading={download.isPending}
              size='sm'
              variant='outline'
              onClick={() => download.mutate()}
            />
          ) : null}
          {canDelete ? (
            <Button
              className={manageGray}
              color='gray'
              label={t`Archive`}
              size='sm'
              variant='outline'
              onClick={() => setOpen(open === 'archive' ? null : 'archive')}
            />
          ) : null}
          {canDelete && canDeleteForGood ? (
            <Button
              className={manageButton}
              color='red'
              label={t`Delete`}
              size='sm'
              variant='outline'
              onClick={() => setOpen(open === 'delete' ? null : 'delete')}
            />
          ) : null}
        </div>
      </div>

      {open === 'rename' ? (
        <div
          className='space-y-2 rounded-xl border border-gray-4 p-3'
          data-testid='agent-manage-rename'
        >
          <InputText label={t`Name`} value={newName} onChange={setNewName} />
          <InputTextarea
            label={t`What it does`}
            rows={2}
            value={newPurpose}
            onChange={setNewPurpose}
          />
          <div className='flex gap-2'>
            <Button
              disabled={!newName.trim()}
              label={t`Save`}
              loading={rename.isPending}
              size='xs'
              onClick={() => rename.mutate()}
            />
            <Button
              color='gray'
              label={t`Cancel`}
              size='xs'
              variant='outline'
              onClick={close}
            />
          </div>
        </div>
      ) : null}

      {open === 'import' ? (
        <div className='rounded-xl border border-gray-4 p-3'>
          <ImportNewVersion onClose={close} />
        </div>
      ) : null}

      {open === 'archive' ? (
        <div
          className='space-y-2 rounded-xl border border-orange-4 bg-orange-2 p-3 text-12 text-orange-11'
          data-testid='agent-manage-archive'
        >
          <p>
            {inUse
              ? t`Workflows still use this agent. Archived agents refuse new runs, so those steps will stop working until you restore it. Archive anyway?`
              : t`An archived agent refuses new runs and leaves the list. You can restore it later from Archived.`}
          </p>
          <div className='flex gap-2'>
            <Button
              color='orange'
              label={inUse ? t`Archive anyway` : t`Archive`}
              loading={archive.isPending}
              size='xs'
              onClick={() => archive.mutate()}
            />
            <Button
              color='gray'
              label={t`Cancel`}
              size='xs'
              variant='outline'
              onClick={close}
            />
          </div>
        </div>
      ) : null}

      {open === 'delete' ? (
        <div
          className='space-y-2 rounded-xl border border-red-4 bg-red-2 p-3 text-12 text-red-11'
          data-testid='agent-manage-delete'
        >
          <p>{t`Delete this agent, its versions and its test cases for good? This cannot be undone.`}</p>
          <div className='flex gap-2'>
            <Button
              color='red'
              label={t`Delete for good`}
              loading={remove.isPending}
              size='xs'
              onClick={() => remove.mutate()}
            />
            <Button
              color='gray'
              label={t`Cancel`}
              size='xs'
              variant='outline'
              onClick={close}
            />
          </div>
        </div>
      ) : null}

      {error ? (
        <p className='text-12 text-red-11' role='alert'>
          {error}
        </p>
      ) : null}
    </section>
  )
}
