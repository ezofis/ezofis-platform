import { useLingui } from '@lingui/react/macro'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import type { Option } from '@/types/option'
import {
  type AgentModel,
  agentModelError,
  type AgentModelInput,
  type AgentModelProvider,
  agentModelsApi,
  agentModelsKey,
} from '@/api/v6/agentModels'
import Badge from '@/components/base/Badge'
import Button from '@/components/base/button/Button'
import ConfirmDialog from '@/components/base/ConfirmDialog'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputText from '@/components/base/inputs/InputText'
import InputPassword from '@/components/base/inputs/password/InputPassword'
import Modal from '@/components/base/Modal'
import Skeleton from '@/components/base/Skeleton'
import showToast from '@/components/base/toast/showToast'
import SettingsPageHeader from './SettingsPageHeader'

const PROVIDERS: Option[] = [
  { id: 'azure-openai', name: 'Azure OpenAI', value: 'azure-openai' },
  {
    id: 'openai-compatible',
    name: 'OpenAI compatible',
    value: 'openai-compatible',
  },
]

const emptyForm: Required<AgentModelInput> = {
  api_key: '',
  api_version: '',
  deployment: '',
  endpoint: '',
  label: '',
  provider: 'azure-openai',
}

const toForm = (model: AgentModel): Required<AgentModelInput> => ({
  api_key: '',
  api_version: model.api_version ?? '',
  deployment: model.deployment,
  endpoint: model.endpoint,
  label: model.label,
  provider: model.provider,
})

/** Add or edit one model. The key box is always empty: a saved key is never sent back. */
const ModelDialog = ({
  model,
  onClose,
  onSaved,
}: {
  model: AgentModel | null
  onClose: () => void
  onSaved: () => void
}) => {
  const { t } = useLingui()
  const [form, setForm] = useState(() => (model ? toForm(model) : emptyForm))
  const set = (patch: Partial<Required<AgentModelInput>>) =>
    setForm((f) => ({ ...f, ...patch }))

  // A new address with the old key would send that key somewhere else, so the service asks for it again.
  const moved =
    model != null &&
    (form.provider !== model.provider ||
      form.endpoint.trim() !== model.endpoint ||
      form.api_version.trim() !== (model.api_version ?? ''))
  const keyNeeded = model == null || moved
  const ready =
    form.label.trim() !== '' &&
    form.endpoint.trim() !== '' &&
    form.deployment.trim() !== '' &&
    (!keyNeeded || form.api_key.trim() !== '')

  const save = useMutation({
    mutationFn: () => {
      const { api_key, ...fields } = form
      const body = api_key.trim()
        ? { ...fields, api_key: api_key.trim() }
        : fields
      return model
        ? agentModelsApi.update(model.id, body)
        : agentModelsApi.create(body)
    },
    onError: (e) =>
      showToast({
        message:
          agentModelError(e) ??
          t`That did not work. Nothing was saved. Try again.`,
        variant: 'error',
      }),
    onSuccess: () => {
      showToast({ message: t`Model saved.`, variant: 'success' })
      onSaved()
    },
  })

  return (
    <Modal closeOnInteractOutside={false} width={520} opened onClose={onClose}>
      <form
        className='space-y-3 p-5'
        onSubmit={(e) => {
          e.preventDefault()
          if (ready) save.mutate()
        }}
      >
        <h3 className='text-16 font-semibold text-gray-13'>
          {model ? t`Edit model` : t`Add your model`}
        </h3>
        <InputText
          label={t`Name`}
          value={form.label}
          required
          onChange={(label) => set({ label })}
        />
        <InputSelect
          dropdownZIndex={30001}
          label={t`Provider`}
          options={PROVIDERS}
          value={PROVIDERS.find((p) => p.value === form.provider) ?? null}
          required
          onChange={(o) =>
            o && set({ provider: o.value as AgentModelProvider })
          }
        />
        <InputText
          description={t`The https address of your AI service.`}
          label={t`Endpoint`}
          value={form.endpoint}
          required
          onChange={(endpoint) => set({ endpoint })}
        />
        <InputText
          value={form.deployment}
          required
          label={
            form.provider === 'azure-openai'
              ? t`Deployment name`
              : t`Model name`
          }
          onChange={(deployment) => set({ deployment })}
        />
        {form.provider === 'azure-openai' && (
          <InputText
            label={t`API version`}
            value={form.api_version}
            optional
            onChange={(api_version) => set({ api_version })}
          />
        )}
        <InputPassword
          autoComplete='new-password'
          label={t`API key`}
          required={keyNeeded}
          value={form.api_key}
          description={
            keyNeeded
              ? t`Stored encrypted and never shown again.`
              : t`Leave empty to keep the saved key.`
          }
          onChange={(api_key) => set({ api_key })}
        />
        <div className='flex justify-end gap-2 pt-2'>
          <Button
            color='gray'
            label={t`Cancel`}
            type='button'
            variant='outline'
            onClick={onClose}
          />
          <Button
            disabled={!ready}
            label={t`Save`}
            loading={save.isPending}
            type='submit'
          />
        </div>
      </form>
    </Modal>
  )
}

/** Settings → AI Models: the account's own models (administrators only). */
export default function AgentOwnModels({ onBack }: { onBack: () => void }) {
  const { t } = useLingui()
  const client = useQueryClient()
  const models = useQuery({
    queryFn: agentModelsApi.list,
    queryKey: agentModelsKey,
    retry: false,
  })
  const [editing, setEditing] = useState<AgentModel | 'new' | null>(null)
  const [deleting, setDeleting] = useState<AgentModel | null>(null)

  const refresh = () => client.invalidateQueries({ queryKey: agentModelsKey })
  const failed = (e: unknown) =>
    showToast({
      message: agentModelError(e) ?? t`That did not work. Try again.`,
      variant: 'error',
    })

  const test = useMutation({
    mutationFn: (model: AgentModel) => agentModelsApi.test(model.id),
    onError: failed,
    onSuccess: (result) => {
      showToast({
        message: result.ok
          ? t`The model answered.`
          : (result.error ?? t`The model did not answer.`),
        variant: result.ok ? 'success' : 'error',
      })
      void refresh()
    },
  })
  const setDefault = useMutation({
    mutationFn: (model: AgentModel) =>
      model.is_default
        ? agentModelsApi.clearDefault()
        : agentModelsApi.makeDefault(model.id),
    onError: failed,
    onSuccess: () => void refresh(),
  })
  const remove = useMutation({
    mutationFn: (model: AgentModel) => agentModelsApi.remove(model.id),
    onError: failed,
    onSuccess: () => {
      setDeleting(null)
      void refresh()
    },
  })

  return (
    <div className='flex h-full min-h-0 flex-col overflow-hidden'>
      <SettingsPageHeader title={t`AI Models`} onBack={onBack} />
      <main className='ez-scrollbar min-h-0 flex-1 overflow-y-auto bg-[var(--surface)] px-4 py-4'>
        <div className='mx-auto max-w-3xl'>
          <section aria-label={t`Your own models`} className='space-y-3'>
            <div className='flex flex-wrap items-start justify-between gap-3'>
              <div className='min-w-0 flex-1 basis-64'>
                <h1 className='text-16 font-semibold text-gray-12'>{t`Your own models`}</h1>
                <p className='text-12 text-gray-10'>
                  {t`Connect your own AI service. Agents run on the model you mark as default; with no default they use the EZOFIS models.`}
                </p>
              </div>
              {models.data && (
                <Button
                  icon='lucide:plus'
                  label={t`Add model`}
                  size='xs'
                  onClick={() => setEditing('new')}
                />
              )}
            </div>

            {models.isLoading ? (
              <Skeleton className='h-20' />
            ) : models.isError || !models.data ? (
              <div className='flex items-center gap-2 text-13 text-gray-11'>
                <span>{t`Could not load your models.`}</span>
                <Button
                  color='gray'
                  label={t`Try again`}
                  size='xs'
                  variant='outline'
                  onClick={() => void models.refetch()}
                />
              </div>
            ) : models.data.length === 0 ? (
              <p className='rounded-xl border border-gray-4 p-4 text-13 text-gray-10'>
                {t`You have not added a model. Agents use the EZOFIS models.`}
              </p>
            ) : (
              <ul className='divide-y divide-gray-3 rounded-xl border border-gray-4'>
                {models.data.map((model) => (
                  <li
                    className='flex flex-wrap items-center gap-3 p-3'
                    key={model.id}
                  >
                    <div className='min-w-0 flex-1 basis-64'>
                      <div className='flex flex-wrap items-center gap-2'>
                        <span className='text-14 font-medium text-gray-12'>
                          {model.label}
                        </span>
                        {model.is_default && (
                          <Badge color='violet' label={t`Default`} />
                        )}
                        {model.last_test_ok === true && (
                          <Badge color='green' label={t`Test passed`} />
                        )}
                        {model.last_test_ok === false && (
                          <Badge color='red' label={t`Test failed`} />
                        )}
                      </div>
                      <div className='text-12 break-all text-gray-10'>
                        {model.deployment} · {model.endpoint}
                        {model.key_hint ? ` · ${model.key_hint}` : ''}
                      </div>
                    </div>
                    <div className='flex flex-wrap gap-1'>
                      <Button
                        color='gray'
                        label={t`Test`}
                        size='xs'
                        variant='outline'
                        loading={
                          test.isPending && test.variables?.id === model.id
                        }
                        onClick={() => test.mutate(model)}
                      />
                      <Button
                        color='gray'
                        disabled={setDefault.isPending}
                        size='xs'
                        variant='outline'
                        label={
                          model.is_default ? t`Stop using` : t`Use as default`
                        }
                        onClick={() => setDefault.mutate(model)}
                      />
                      <Button
                        color='gray'
                        label={t`Edit`}
                        size='xs'
                        variant='ghost'
                        onClick={() => setEditing(model)}
                      />
                      <Button
                        color='red'
                        label={t`Delete`}
                        size='xs'
                        variant='ghost'
                        onClick={() => setDeleting(model)}
                      />
                    </div>
                  </li>
                ))}
              </ul>
            )}

            {editing && (
              <ModelDialog
                model={editing === 'new' ? null : editing}
                onClose={() => setEditing(null)}
                onSaved={() => {
                  setEditing(null)
                  void refresh()
                }}
              />
            )}
            <ConfirmDialog
              cancelLabel={t`Cancel`}
              confirmLabel={t`Delete`}
              description={t`The model and its saved key are removed. If it is the default, agents go back to the EZOFIS models.`}
              isConfirming={remove.isPending}
              opened={deleting != null}
              title={t`Delete this model?`}
              variant='danger'
              onCancel={() => setDeleting(null)}
              onConfirm={() => deleting && remove.mutate(deleting)}
            />
          </section>
        </div>
      </main>
    </div>
  )
}
