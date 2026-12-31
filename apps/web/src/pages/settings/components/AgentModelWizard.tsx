import { msg } from '@lingui/core/macro'
import { useLingui } from '@lingui/react/macro'
import { useMutation, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import {
  type AgentModel,
  agentModelError,
  type AgentModelInput,
  agentModelProviders,
  agentModelsApi,
} from '@/api/v6/agentModels'
import Icon from '@/components/base/icon/Icon'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputText from '@/components/base/inputs/InputText'
import InputPassword from '@/components/base/inputs/password/InputPassword'
import showToast from '@/components/base/toast/showToast'
import useLeaveGuardStore from '@/stores/useLeaveGuardStore'
import { isPresetAddress } from './AgentProviderPicker'
import { listOpenRouterModels } from './openRouter'
import SettingsFormSection from './SettingsFormSection'
import SettingsWizardLayout from './SettingsWizardLayout'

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

interface Props {
  /** The model being edited; null to add one. */
  model: AgentModel | null
  /** Where a new model starts from, chosen in the provider list. */
  preset?: { auth?: 'entra'; vendor?: string } & Pick<
    AgentModelInput,
    'api_key' | 'endpoint' | 'label' | 'provider'
  >
  onBackToSettings: () => void
  onCancel: () => void
  /** Set when the provider was chosen from the list: shows that as the first step. */
  onChooseProvider?: () => void
  /** Gets the server's answer: the saved model. */
  onSaved: (saved?: unknown) => void
}

/** Add or edit one model on one page. The key box starts empty: a saved key is never sent back. */
export default function AgentModelWizard({
  model,
  preset,
  onBackToSettings,
  onCancel,
  onChooseProvider,
  onSaved,
}: Props) {
  const { t } = useLingui()
  const [form, setForm] = useState(() => {
    if (model) return toForm(model)
    const { auth: _, vendor: __, ...fields } = preset ?? {}
    return { ...emptyForm, ...fields }
  })
  // Azure can also sign in with Entra ID. It is sent in the key's place, so it is stored and hidden the same way.
  const [auth, setAuth] = useState<'api-key' | 'entra'>(
    preset?.auth ?? 'api-key',
  )
  const [entra, setEntra] = useState({ client: '', secret: '', tenant: '' })
  const set = (patch: Partial<Required<AgentModelInput>>) =>
    setForm((f) => ({ ...f, ...patch }))

  // A new address with the old key would send that key somewhere else, so the service asks for it again.
  const moved =
    model != null &&
    (form.provider !== model.provider ||
      form.endpoint.trim() !== model.endpoint ||
      form.api_version.trim() !== (model.api_version ?? ''))
  const keyNeeded = model == null || moved

  const usesEntra = form.provider === 'azure-openai' && auth === 'entra'
  const entraParts = [entra.tenant, entra.client, entra.secret].map((v) =>
    v.trim(),
  )
  const entraStarted = entraParts.some(Boolean)
  const typedKey = form.api_key.trim()
  const entraKey = entraParts.every(Boolean)
    ? `entra:${entraParts.join(':')}`
    : ''
  const credential = usesEntra ? entraKey : typedKey

  const modelReady = form.label.trim() !== '' && form.deployment.trim() !== ''
  const connectionReady =
    form.endpoint.trim() !== '' &&
    (credential !== '' || (!keyNeeded && !(usesEntra && entraStarted)))

  const save = useMutation({
    mutationFn: (): Promise<unknown> => {
      const { api_key: _, ...fields } = form
      const body = credential ? { ...fields, api_key: credential } : fields
      return model
        ? agentModelsApi.update(model.id, body)
        : agentModelsApi.create(body)
    },
    onError: (e) =>
      showToast({
        message:
          agentModelError(e) ??
          ((e as { response?: { status?: number } })?.response?.status === 503
            ? t`The server cannot store keys right now, so nothing was saved. Ask your administrator to check the model key setting.`
            : t`That did not work. Nothing was saved. Try again.`),
        variant: 'error',
      }),
    onSuccess: (response) => {
      showToast({ message: t`Model saved.`, variant: 'success' })
      onSaved((response as { data?: unknown } | undefined)?.data)
    },
  })

  // OpenRouter publishes its model list, so the name can be picked; if it cannot be read, it is typed as usual.
  const openRouterModels = useQuery({
    enabled: form.endpoint.includes('openrouter.ai'),
    queryFn: listOpenRouterModels,
    queryKey: ['openrouter', 'models'],
    retry: false,
  })
  const modelOptions = (openRouterModels.data ?? [])
    .filter((id) => id.startsWith(preset?.vendor ?? ''))
    .map((id) => ({ id, name: id, value: id }))

  const signInMethods = [
    { id: 'api-key', name: t`API key`, value: 'api-key' },
    { id: 'entra', name: t`Microsoft Entra ID`, value: 'entra' },
  ]

  // Adding comes from the provider list, which stays shown as the first step.
  const adding = onChooseProvider != null
  const details = {
    description: t`Name and model`,
    icon: 'tabler:cpu',
    id: adding ? 1 : 0,
    label: t`Model details`,
  }
  const steps = adding
    ? [
        {
          description: t`Choose a provider`,
          icon: 'tabler:building-store',
          id: 0,
          label: t`Provider`,
        },
        details,
      ]
    : [details]
  // Going back to the list drops what was typed here, so ask first.
  const chooseProvider = () =>
    useLeaveGuardStore.getState().requestLeave(() => onChooseProvider?.())
  const modelLabel =
    form.provider === 'azure-openai' ? t`Deployment name` : t`Model name`
  const providerName = form.endpoint.includes('openrouter.ai')
    ? 'OpenRouter'
    : (agentModelProviders.find((p) => p.value === form.provider)?.name ??
      form.provider)
  const hint = model?.key_hint
  const connectedBy = usesEntra
    ? t`Microsoft Entra ID`
    : preset?.api_key
      ? t`Signed in with OpenRouter`
      : hint
        ? t`Saved key ${hint}`
        : t`API key`
  const fixedAddress = adding
    ? Boolean(preset?.endpoint)
    : isPresetAddress(model?.endpoint ?? '')
  const connectionFields = (
    <>
      {!fixedAddress && (
        <InputText
          description={t`The https address of your AI service.`}
          label={`${t`Endpoint`} *`}
          value={form.endpoint}
          onChange={(endpoint) => set({ endpoint })}
        />
      )}
      {!adding && form.provider === 'azure-openai' && (
        <InputText
          label={t`API version`}
          value={form.api_version}
          optional
          onChange={(api_version) => set({ api_version })}
        />
      )}
      {!adding && form.provider === 'azure-openai' && (
        <InputSelect
          label={t`Sign-in method`}
          options={signInMethods}
          value={signInMethods.find((m) => m.value === auth) ?? null}
          onChange={(o) => o && setAuth(o.value as 'api-key' | 'entra')}
        />
      )}
      {usesEntra ? (
        <>
          <InputText
            label={t`Directory (tenant) ID`}
            value={entra.tenant}
            onChange={(tenant) => setEntra((v) => ({ ...v, tenant }))}
          />
          <InputText
            label={t`Application (client) ID`}
            value={entra.client}
            onChange={(client) => setEntra((v) => ({ ...v, client }))}
          />
          <InputPassword
            autoComplete='new-password'
            label={t`Client secret`}
            value={entra.secret}
            description={
              keyNeeded
                ? t`Stored encrypted and never shown again. The app needs the Cognitive Services OpenAI User role.`
                : t`Leave the three fields empty to keep the saved sign-in.`
            }
            onChange={(secret) => setEntra((v) => ({ ...v, secret }))}
          />
        </>
      ) : adding && preset?.api_key ? null : (
        <InputPassword
          autoComplete='new-password'
          label={keyNeeded ? `${t`API key`} *` : t`API key`}
          value={form.api_key}
          description={
            keyNeeded
              ? t`Stored encrypted and never shown again.`
              : t`Leave empty to keep the saved key.`
          }
          onChange={(api_key) => set({ api_key })}
        />
      )}
    </>
  )

  return (
    <SettingsWizardLayout
      activeStep={details.id}
      entityName={form.label}
      headerDescription={details.description}
      headerTitle={details.label}
      isNewItem={model == null}
      isNextDisabled={!(modelReady && connectionReady)}
      isSaving={save.isPending}
      moduleTitle={msg`AI Models`}
      saveLabel={model ? t`Update Model` : t`Save Model`}
      steps={steps}
      unsavedValue={{ ...form, auth, ...entra }}
      setupTitle={model ? msg`Edit Model` : msg`Add Model`}
      onBack={chooseProvider}
      onBackToSettings={onBackToSettings}
      onCancel={onCancel}
      onSave={() => {
        if (modelReady && connectionReady) save.mutate()
      }}
      onStepChange={(i) => {
        if (i !== details.id) chooseProvider()
      }}
    >
      <SettingsFormSection>
        <InputText
          autoFocus={!model}
          label={`${t`Name`} *`}
          placeholder={t`e.g. Our finance model`}
          value={form.label}
          onChange={(label) => set({ label })}
        />
        <div className='flex items-center gap-3 rounded-lg border border-[var(--border-default)] bg-surface p-4'>
          <Icon
            className='text-accent-9 size-5 shrink-0'
            name='lucide:circle-check'
          />
          <span className='min-w-0 flex-1'>
            <span className='block truncate text-14 font-semibold text-gray-13'>
              {preset?.label || providerName}
            </span>
            <span className='block text-12 text-gray-10'>{connectedBy}</span>
          </span>
        </div>
        {modelOptions.length > 0 ? (
          <InputSelect
            label={`${modelLabel} *`}
            options={modelOptions}
            value={
              modelOptions.find((o) => o.value === form.deployment) ?? null
            }
            onChange={(o) => set({ deployment: o?.value ?? '' })}
          />
        ) : (
          <InputText
            label={`${modelLabel} *`}
            value={form.deployment}
            onChange={(deployment) => set({ deployment })}
          />
        )}
        {connectionFields}
      </SettingsFormSection>
    </SettingsWizardLayout>
  )
}
