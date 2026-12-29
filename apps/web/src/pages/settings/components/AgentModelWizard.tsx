import { msg } from '@lingui/core/macro'
import { useLingui } from '@lingui/react/macro'
import { useMutation } from '@tanstack/react-query'
import { useState } from 'react'
import {
  type AgentModel,
  agentModelError,
  type AgentModelInput,
  type AgentModelProvider,
  agentModelProviders,
  agentModelsApi,
} from '@/api/v6/agentModels'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputText from '@/components/base/inputs/InputText'
import InputPassword from '@/components/base/inputs/password/InputPassword'
import showToast from '@/components/base/toast/showToast'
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
  onBackToSettings: () => void
  onCancel: () => void
  onSaved: () => void
}

/** Add or edit one model, in the same steps as users and groups. The key box starts empty: a saved key is never sent back. */
export default function AgentModelWizard({
  model,
  onBackToSettings,
  onCancel,
  onSaved,
}: Props) {
  const { t } = useLingui()
  const [step, setStep] = useState(0)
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

  const modelReady = form.label.trim() !== '' && form.deployment.trim() !== ''
  const connectionReady =
    form.endpoint.trim() !== '' && (!keyNeeded || form.api_key.trim() !== '')

  const save = useMutation({
    mutationFn: (): Promise<unknown> => {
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

  const steps = [
    {
      description: t`Name, provider and model`,
      icon: 'tabler:cpu',
      id: 0,
      label: t`Model details`,
    },
    {
      description: t`Address and key`,
      icon: 'tabler:plug-connected',
      id: 1,
      label: t`Connection`,
    },
    {
      description: t`Check and save`,
      icon: 'tabler:check',
      id: 2,
      label: t`Review`,
    },
  ]
  const provider = agentModelProviders.find((p) => p.value === form.provider)
  const modelLabel =
    form.provider === 'azure-openai' ? t`Deployment name` : t`Model name`
  const summary = [
    [t`Name`, form.label],
    [t`Provider`, provider?.name ?? form.provider],
    [modelLabel, form.deployment],
    [t`Endpoint`, form.endpoint],
    [t`API key`, form.api_key ? t`New key entered` : (model?.key_hint ?? '—')],
  ]

  return (
    <SettingsWizardLayout
      activeStep={step}
      entityName={form.label}
      headerDescription={steps[step].description}
      headerTitle={steps[step].label}
      isNewItem={model == null}
      isSaving={save.isPending}
      moduleTitle={msg`AI Models`}
      saveLabel={model ? t`Update Model` : t`Save Model`}
      steps={steps}
      unsavedValue={form}
      isNextDisabled={
        step === 0 ? !modelReady : !(modelReady && connectionReady)
      }
      setupTitle={model ? msg`Edit Model` : msg`Add Model`}
      onBack={() => setStep((s) => s - 1)}
      onBackToSettings={onBackToSettings}
      onCancel={onCancel}
      onNext={() => setStep((s) => s + 1)}
      onSave={() => {
        if (modelReady && connectionReady) save.mutate()
      }}
      onStepChange={setStep}
    >
      {step === 0 && (
        <SettingsFormSection>
          <InputText
            autoFocus={!model}
            label={`${t`Name`} *`}
            placeholder={t`e.g. Our finance model`}
            value={form.label}
            onChange={(label) => set({ label })}
          />
          <InputSelect
            label={`${t`Provider`} *`}
            options={agentModelProviders}
            value={provider ?? null}
            onChange={(o) =>
              o && set({ provider: o.value as AgentModelProvider })
            }
          />
          <InputText
            label={`${modelLabel} *`}
            value={form.deployment}
            onChange={(deployment) => set({ deployment })}
          />
        </SettingsFormSection>
      )}
      {step === 1 && (
        <SettingsFormSection>
          <InputText
            description={t`The https address of your AI service.`}
            label={`${t`Endpoint`} *`}
            value={form.endpoint}
            onChange={(endpoint) => set({ endpoint })}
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
            label={keyNeeded ? `${t`API key`} *` : t`API key`}
            value={form.api_key}
            description={
              keyNeeded
                ? t`Stored encrypted and never shown again.`
                : t`Leave empty to keep the saved key.`
            }
            onChange={(api_key) => set({ api_key })}
          />
        </SettingsFormSection>
      )}
      {step === 2 && (
        <SettingsFormSection>
          <div className='rounded-[14px] border border-[var(--border-default)] bg-surface p-6'>
            <h3 className='text-md mb-6 font-semibold text-[var(--gray-13)]'>
              {t`Model Summary`}
            </h3>
            <dl className='grid grid-cols-1 gap-x-12 gap-y-4 text-sm md:grid-cols-2'>
              {summary.map(([label, value]) => (
                <div key={label}>
                  <dt className='text-gray-10'>{label}</dt>
                  <dd className='font-medium break-all text-gray-13'>
                    {value}
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        </SettingsFormSection>
      )}
    </SettingsWizardLayout>
  )
}
