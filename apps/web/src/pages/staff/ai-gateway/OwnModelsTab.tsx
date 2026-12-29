import type { AxiosError } from 'axios'
import { useLingui } from '@lingui/react/macro'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { getV6ApiErrorMessage } from '@/api/v6/auth'
import {
  addOwnModel,
  editOwnModel,
  listOwnModels,
  type OwnModel,
  removeOwnModel,
  testOwnModel,
} from '@/api/v6/staff'
import Alert from '@/components/base/Alert'
import Badge from '@/components/base/Badge'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import ConfirmDialog from '@/components/base/ConfirmDialog'
import InputSwitch from '@/components/base/inputs/InputSwitch'
import InputText from '@/components/base/inputs/InputText'
import Menu from '@/components/base/menu/Menu'
import MenuItem from '@/components/base/menu/MenuItem'
import Modal from '@/components/base/Modal'
import showToast from '@/components/base/toast/showToast'
import { h2, muted, tableWrap, td, th } from './styles'
import TabLoading from './TabLoading'

type Editing = { mode: 'add' } | { mode: 'edit'; row: OwnModel } | null

/** Staff console → AI gateway → Our own models: models we host ourselves; add, switch on/off, key, test, edit, remove. */
const OwnModelsTab = () => {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const [editing, setEditing] = useState<Editing>(null)
  const [removing, setRemoving] = useState<null | OwnModel>(null)
  const [name, setName] = useState('')
  const [model, setModel] = useState('')
  const [apiBase, setApiBase] = useState('')
  const [apiKey, setApiKey] = useState('')

  const { data, error, isLoading } = useQuery({
    queryFn: listOwnModels,
    queryKey: ['staff', 'ai-gateway', 'own-models'],
    retry: false,
  })
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['staff', 'ai-gateway'] })
  }
  const fail = (e: unknown, fallback: string) =>
    showToast({
      message: getV6ApiErrorMessage((e as AxiosError).response?.data, fallback),
      variant: 'error',
    })

  const toggle = useMutation({
    mutationFn: (v: { enabled: boolean; id: string }) =>
      editOwnModel(v.id, { enabled: v.enabled }),
    onError: (e) => fail(e, t`The change could not be saved.`),
    onSuccess: refresh,
  })
  const remove = useMutation({
    mutationFn: (id: string) => removeOwnModel(id),
    onError: (e) => fail(e, t`The model could not be removed.`),
    onSuccess: () => {
      setRemoving(null)
      refresh()
    },
  })
  const test = useMutation({
    mutationFn: (id: string) => testOwnModel(id),
    onError: (e) => fail(e, t`The test could not run.`),
    onSuccess: (r) =>
      showToast({
        message: r.ok ? t`Connected in ${r.ms} ms.` : r.message,
        variant: r.ok ? 'success' : 'error',
      }),
  })
  const save = useMutation({
    mutationFn: async () => {
      if (editing?.mode === 'edit') {
        const row = editing.row
        await editOwnModel(row.id, {
          ...(row.custom
            ? { api_base: apiBase.trim(), model: model.trim() }
            : {}),
          ...(apiKey ? { api_key: apiKey } : {}),
        })
      } else {
        await addOwnModel({
          api_base: apiBase.trim(),
          api_key: apiKey || undefined,
          model: model.trim(),
          name: name.trim(),
        })
      }
    },
    onError: (e) => fail(e, t`The model could not be saved.`),
    onSuccess: () => {
      setEditing(null)
      refresh()
    },
  })

  const open = (next: Editing) => {
    setName('')
    setApiKey('')
    setModel(next?.mode === 'edit' ? next.row.model : '')
    setApiBase(next?.mode === 'edit' ? next.row.api_base : '')
    setEditing(next)
  }

  if (isLoading) return <TabLoading />
  if (error || !data) {
    return <Alert text={t`The AI service did not answer.`} variant='red' />
  }
  const canSave =
    editing?.mode === 'edit'
      ? apiKey !== '' ||
        (editing.row.custom && model.trim() !== '' && apiBase.trim() !== '')
      : name.trim() !== '' && model.trim() !== '' && apiBase.trim() !== ''
  const editingBuiltIn = editing?.mode === 'edit' && !editing.row.custom
  const removeName = removing?.id ?? ''
  const toggleLabel = (id: string) => t`Use ${id} in routing`
  const moreLabel = (id: string) => t`More actions for ${id}`

  return (
    <section className='space-y-4'>
      <div className='flex flex-wrap items-start justify-between gap-3'>
        <div>
          <h2 className={h2}>{t`Our own models`}</h2>
          <p className={muted}>
            {t`Models we host ourselves. A model without a key cannot be called.`}
          </p>
        </div>
        <Button
          icon='lucide:plus'
          label={t`Add Own Model`}
          onClick={() => open({ mode: 'add' })}
        />
      </div>

      <div className={tableWrap}>
        <table className='w-full'>
          <thead>
            <tr>
              <th className={th}>{t`Entry name`}</th>
              <th className={th}>{t`Model`}</th>
              <th className={th}>{t`Address`}</th>
              <th className={th}>{t`Master template`}</th>
              <th className={th}>{t`Key`}</th>
              <th className={th}>{t`Test connection`}</th>
              <th className={th}>{t`Actions`}</th>
            </tr>
          </thead>
          <tbody>
            {data.models.map((b) => (
              <tr key={b.id}>
                <td className={`${td} font-semibold text-gray-13`}>{b.id}</td>
                <td className={`${td} whitespace-nowrap`}>{b.model}</td>
                <td className={`${td} font-mono text-12`}>{b.address}</td>
                <td className={td}>
                  <InputSwitch
                    aria-label={toggleLabel(b.id)}
                    checked={b.enabled}
                    onChange={(enabled) => toggle.mutate({ enabled, id: b.id })}
                  />
                </td>
                <td className={td}>
                  <Badge
                    color={b.has_key ? 'green' : 'red'}
                    label={b.has_key ? t`Key set` : t`missing`}
                  />
                </td>
                <td className={td}>
                  {b.has_key ? (
                    <button
                      className='text-14 font-medium text-primary-9 hover:underline'
                      disabled={test.isPending}
                      type='button'
                      onClick={() => test.mutate(b.id)}
                    >
                      {t`Test connection`}
                    </button>
                  ) : (
                    <button
                      className='text-14 font-medium text-primary-9 hover:underline'
                      type='button'
                      onClick={() => open({ mode: 'edit', row: b })}
                    >
                      {t`Add key`}
                    </button>
                  )}
                </td>
                <td className={td}>
                  <Menu
                    position='bottom-end'
                    target={
                      <IconButton
                        ariaLabel={moreLabel(b.id)}
                        icon='lucide:ellipsis'
                        variant='ghost'
                      />
                    }
                  >
                    <MenuItem
                      label={t`Edit`}
                      onClick={() => open({ mode: 'edit', row: b })}
                    />
                    {b.custom && (
                      <MenuItem
                        className='text-red-11'
                        label={t`Remove`}
                        onClick={() => setRemoving(b)}
                      />
                    )}
                  </Menu>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {data.models.length === 0 && (
          <p className={`${muted} px-4 py-4`}>{t`No own models yet.`}</p>
        )}
      </div>

      <Modal
        opened={editing !== null}
        width={560}
        onClose={() => setEditing(null)}
      >
        <div className='space-y-4 p-5'>
          <h3 className='text-16 font-semibold text-gray-13'>
            {editing?.mode === 'add' ? t`Add own model` : t`Edit own model`}
          </h3>
          {editing?.mode === 'add' && (
            <InputText
              description={t`Letters, digits, dots and hyphens. It is shown as private/ plus this name.`}
              label={t`Entry name`}
              value={name}
              required
              onChange={setName}
            />
          )}
          <InputText
            disabled={editingBuiltIn}
            label={t`Model`}
            value={model}
            required
            onChange={setModel}
          />
          <InputText
            disabled={editingBuiltIn}
            label={t`Address`}
            placeholder='https://host.example.net/v1'
            value={apiBase}
            required
            onChange={setApiBase}
          />
          <InputText
            autoComplete='off'
            disabled={!data.can_store_key}
            label={t`API key`}
            type='password'
            value={apiKey}
            description={
              data.can_store_key
                ? t`Stored encrypted and not shown again. Leave empty to keep the saved key.`
                : t`Keys cannot be stored until an encryption key is configured on the AI service.`
            }
            onChange={setApiKey}
          />
          <div className='flex gap-2'>
            <Button
              disabled={!canSave}
              label={t`Save`}
              loading={save.isPending}
              onClick={() => save.mutate()}
            />
            <Button
              label={t`Cancel`}
              variant='outline'
              onClick={() => setEditing(null)}
            />
          </div>
        </div>
      </Modal>

      <ConfirmDialog
        cancelLabel={t`Cancel`}
        confirmLabel={t`Remove`}
        description={t`Burgr can no longer route to it. Nothing else is deleted.`}
        isConfirming={remove.isPending}
        opened={removing !== null}
        title={t`Remove ${removeName}?`}
        variant='danger'
        onCancel={() => setRemoving(null)}
        onConfirm={() => removing && remove.mutate(removing.id)}
      />
    </section>
  )
}

OwnModelsTab.displayName = 'OwnModelsTab'
export default OwnModelsTab
