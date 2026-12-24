import type { AxiosError } from 'axios'
import { useLingui } from '@lingui/react/macro'
import { useMutation } from '@tanstack/react-query'
import { useState } from 'react'
import { getV6ApiErrorMessage } from '@/api/v6/auth'
import {
  addGatewayModel,
  type GatewayModel,
  type GatewayModelBody,
} from '@/api/v6/staff'
import Alert from '@/components/base/Alert'
import Button from '@/components/base/button/Button'
import InputSwitch from '@/components/base/inputs/InputSwitch'
import InputText from '@/components/base/inputs/InputText'
import cn from '@/utils/cn'

const CAPABILITIES = ['vision', 'tools', 'json', 'text'] as const

type Props = {
  canStoreKey: boolean
  models: GatewayModel[]
  onCancel: () => void
  onCreated: () => void
}

const slugOf = (value: string) =>
  value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')

const box = 'rounded-xl border border-gray-4 bg-surface p-4'

/**
 * Staff console → AI gateway → Models → Add New Model (shown in a popup): pick a provider, name the model and what
 * it can do, and use the provider's saved key or paste one. A key typed here is stored encrypted and not shown again.
 */
const NewModelForm = ({ canStoreKey, models, onCancel, onCreated }: Props) => {
  const { t } = useLingui()
  const [provider, setProvider] = useState('openai')
  const [modelId, setModelId] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [caps, setCaps] = useState<string[]>(['text'])
  const [enabled, setEnabled] = useState(true)

  const create = useMutation({
    mutationFn: (body: GatewayModelBody) => addGatewayModel(body),
    onSuccess: onCreated,
  })

  const known: { id: string; name: string; note: string }[] = [
    { id: 'openai', name: 'OpenAI', note: t`GPT models` },
    { id: 'anthropic', name: 'Anthropic', note: t`Claude models` },
    { id: 'gemini', name: 'Google', note: t`Gemini models` },
    { id: 'groq', name: 'Groq', note: t`Fast hosted open models` },
  ]
  // A provider the catalog already uses (for example azure) stays choosable.
  const extra = [...new Set(models.map((m) => m.provider))]
    .filter((p) => !known.some((k) => k.id === p))
    .map((p) => ({ id: p, name: p, note: t`Already in the catalog` }))
  const providers = [...known, ...extra]
  const chosen = providers.find((p) => p.id === provider) ?? providers[0]
  const saved = models.find((m) => m.provider === provider && m.has_api_key)

  const bare = modelId.trim()
  const fullId = bare.includes('/') ? bare : `${provider}/${bare}`
  const error = create.error
    ? getV6ApiErrorMessage(
        (create.error as AxiosError).response?.data,
        t`The model could not be added.`,
      )
    : null
  const capLabels: Record<string, string> = {
    json: t`JSON`,
    text: t`Text`,
    tools: t`Tools`,
    vision: t`Vision`,
  }
  const toggleCap = (c: string) =>
    c === 'text'
      ? undefined
      : setCaps(caps.includes(c) ? caps.filter((x) => x !== c) : [...caps, c])

  return (
    <div className='max-h-[80vh] space-y-3 overflow-auto bg-gray-1 p-4'>
      <h3 className='px-1 text-16 font-semibold text-gray-13'>{t`Add New Model`}</h3>

      <div className={box}>
        <h4 className='mb-1 text-14 leading-5 font-semibold text-gray-13'>{t`Which provider?`}</h4>
        <p className='mb-3 text-13 text-gray-10'>{t`Pick one. You can change it later.`}</p>
        <div className='space-y-2' role='radiogroup'>
          {providers.map((p) => (
            <button
              aria-checked={provider === p.id}
              key={p.id}
              role='radio'
              type='button'
              className={cn(
                'flex w-full items-start gap-3 rounded-lg border px-3 py-2.5 text-left transition-colors',
                provider === p.id
                  ? 'border-primary-9 bg-primary-2'
                  : 'border-gray-4 bg-surface hover:bg-gray-2',
              )}
              onClick={() => setProvider(p.id)}
            >
              <span
                className={cn(
                  'mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border',
                  provider === p.id ? 'border-primary-9' : 'border-gray-6',
                )}
              >
                {provider === p.id && (
                  <span className='size-2 rounded-full bg-primary-9' />
                )}
              </span>
              <span>
                <span className='block text-14 font-semibold text-gray-13'>
                  {p.name}
                </span>
                <span className='block text-12 text-gray-10'>{p.note}</span>
              </span>
            </button>
          ))}
        </div>
      </div>

      <div className={box}>
        <h4 className='mb-3 text-14 font-semibold text-gray-13'>{t`Model details`}</h4>
        <InputText
          label={t`Model ID`}
          placeholder={t`e.g. gpt-5.4-large`}
          value={modelId}
          required
          onChange={setModelId}
        />
        <div className='mt-3 mb-1 text-13 font-medium text-gray-12'>{t`Capabilities`}</div>
        <div className='flex flex-wrap gap-2'>
          {CAPABILITIES.map((c) => (
            <button
              aria-pressed={caps.includes(c)}
              key={c}
              type='button'
              className={cn(
                'rounded-full border px-3 py-1 text-12 font-semibold transition-colors',
                caps.includes(c)
                  ? 'border-primary-9 bg-primary-2 text-primary-11'
                  : 'border-gray-5 bg-surface text-gray-11',
                c === 'text' && 'cursor-default',
              )}
              onClick={() => toggleCap(c)}
            >
              {capLabels[c]}
            </button>
          ))}
        </div>
      </div>

      <div className={box}>
        <h4 className='mb-2 text-14 font-semibold text-gray-13'>{t`API key`}</h4>
        {saved ? (
          <p className='text-13 text-gray-10'>
            {t`This model uses the saved ${chosen.name} key`}
            {saved.api_key_last4 && (
              <span className='ml-1 font-mono text-12'>{`sk-••••${saved.api_key_last4}`}</span>
            )}
            {t`. Nothing to add.`}
          </p>
        ) : (
          <InputText
            autoComplete='off'
            disabled={!canStoreKey}
            placeholder={t`Paste the key (optional)`}
            type='password'
            value={apiKey}
            description={
              canStoreKey
                ? t`Stored encrypted and not shown again. You can add it later.`
                : t`Keys cannot be stored until an encryption key is configured on the AI service.`
            }
            onChange={setApiKey}
          />
        )}
      </div>

      <div className={cn(box, 'flex items-center justify-between gap-4')}>
        <div>
          <h4 className='mb-1 text-14 leading-5 font-semibold text-gray-13'>{t`Use in routing`}</h4>
          <p className='text-13 text-gray-10'>
            {t`Switched off models stay in the list but are flagged when chosen.`}
          </p>
        </div>
        <InputSwitch
          aria-label={t`Use in routing`}
          checked={enabled}
          onChange={setEnabled}
        />
      </div>

      {error && <Alert text={error} variant='red' />}
      <div className='flex gap-2'>
        <Button
          disabled={bare === ''}
          label={t`Add model`}
          loading={create.isPending}
          onClick={() =>
            create.mutate({
              api_key: apiKey.trim() || undefined,
              capabilities: caps,
              enabled,
              label: bare.includes('/')
                ? bare.split('/').slice(1).join('/')
                : bare,
              model: fullId,
              slug: slugOf(fullId),
            })
          }
        />
        <Button label={t`Cancel`} variant='outline' onClick={onCancel} />
      </div>
    </div>
  )
}

NewModelForm.displayName = 'NewModelForm'
export default NewModelForm
