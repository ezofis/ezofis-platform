import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import type { AgentModel, AgentModelInput } from '@/api/v6/agentModels'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import Icon from '@/components/base/icon/Icon'
import Modal from '@/components/base/Modal'
import Stepper from '@/components/base/Stepper'
import showToast from '@/components/base/toast/showToast'
import { signInWithOpenRouter } from './openRouter'

/** `vendor` narrows the OpenRouter model list, e.g. to `openai/`. */
export type ProviderPreset = { auth?: 'entra'; vendor?: string } & Pick<
  AgentModelInput,
  'api_key' | 'endpoint' | 'label' | 'provider'
>

interface Provider extends ProviderPreset {
  icon: string
  id: string
}

const compatible = (
  id: string,
  label: string,
  icon: string,
  endpoint: string,
): Provider => ({
  endpoint,
  icon,
  id,
  label,
  provider: 'openai-compatible',
})

// Each one is a starting point for the same two connection types the server has. An empty address is typed by the user.
const providers: Provider[] = [
  compatible(
    'openai',
    'OpenAI',
    'simple-icons:openai',
    'https://api.openai.com/v1',
  ),
  {
    endpoint: '',
    icon: 'logos:microsoft-azure',
    id: 'azure-openai',
    label: 'Azure OpenAI',
    provider: 'azure-openai',
  },
  compatible(
    'google',
    'Google Gemini',
    '/gemini-icon.png',
    'https://generativelanguage.googleapis.com/v1beta/openai',
  ),
  compatible(
    'anthropic',
    'Anthropic',
    '/anthropic-icon.png',
    'https://api.anthropic.com/v1',
  ),
  compatible(
    'openrouter',
    'OpenRouter',
    'simple-icons:openrouter',
    'https://openrouter.ai/api/v1',
  ),
  compatible('xai', 'xAI (Grok)', 'simple-icons:x', 'https://api.x.ai/v1'),
  compatible(
    'huggingface',
    'Hugging Face',
    'logos:hugging-face-icon',
    'https://router.huggingface.co/v1',
  ),
  compatible(
    'nvidia',
    'NVIDIA',
    'simple-icons:nvidia',
    'https://integrate.api.nvidia.com/v1',
  ),
  compatible('ollama', 'Ollama', 'simple-icons:ollama', ''),
  compatible('custom', 'Other (OpenAI compatible)', 'lucide:plug', ''),
]

// Providers whose models can also be reached by signing in to OpenRouter.
const viaOpenRouter: Record<string, string> = {
  openai: 'openai/',
  xai: 'x-ai/',
}

const sameAddress = (a: string, b: string) =>
  a.replace(/\/+$/, '').toLowerCase() === b.replace(/\/+$/, '').toLowerCase()

/** True for a provider whose address never needs typing. */
export const isPresetAddress = (url: string) =>
  providers.some((p) => p.endpoint !== '' && sameAddress(p.endpoint, url))

const isConnected = (p: Provider, models: AgentModel[]) =>
  models.some((m) =>
    p.provider === 'azure-openai'
      ? m.provider === 'azure-openai'
      : p.endpoint !== '' && sameAddress(m.endpoint, p.endpoint),
  )

/** A file in `public` when the path starts with a slash, else an icon name. */
const ProviderIcon = ({
  className,
  icon,
}: {
  className: string
  icon: string
}) =>
  icon.startsWith('/') ? (
    <img alt='' className={className} src={icon} />
  ) : (
    <Icon className={className} name={icon} />
  )

interface Props {
  /** The models already added, to show which providers are in use. */
  models: AgentModel[]
  onBack: () => void
  onSelect: (preset: ProviderPreset) => void
}

/** The first step of adding a model: choose a provider, then how to connect to it. */
export default function AgentProviderPicker({
  models,
  onBack,
  onSelect,
}: Props) {
  const { t } = useLingui()
  const [chosen, setChosen] = useState<null | Provider>(null)
  const [signingIn, setSigningIn] = useState(false)

  const pick = (p: Provider, apiKey?: string, auth?: 'entra') =>
    onSelect({
      api_key: apiKey ?? '',
      auth,
      endpoint: p.endpoint,
      label: p.id === 'custom' ? '' : p.label,
      provider: p.provider,
    })

  const openRouterSignIn = async (p: Provider) => {
    setSigningIn(true)
    try {
      const key = await signInWithOpenRouter()
      if (!key) return
      const vendor = viaOpenRouter[p.id]
      const router = providers.find((r) => r.id === 'openrouter')
      if (!vendor || !router) return pick(p, key)
      const name = p.label
      onSelect({
        api_key: key,
        endpoint: router.endpoint,
        label: t`${name} (via OpenRouter)`,
        provider: router.provider,
        vendor,
      })
    } catch (error) {
      showToast({
        message:
          error instanceof Error && error.message === 'popup-blocked'
            ? t`Allow pop-ups for this site, then try again.`
            : t`OpenRouter sign-in did not work. Try again, or use an API key.`,
        variant: 'error',
      })
    } finally {
      setSigningIn(false)
    }
  }

  const chosenName = chosen?.label ?? ''
  const methods = chosen && [
    ...(chosen.id === 'openrouter' || viaOpenRouter[chosen.id]
      ? [
          {
            description: viaOpenRouter[chosen.id]
              ? t`No key to copy. Billed to your OpenRouter account, and requests pass through OpenRouter.`
              : t`Approve access on OpenRouter. No key to copy.`,
            id: 'oauth',
            title: t`Sign in with OpenRouter`,
          },
        ]
      : []),
    ...(chosen.id === 'azure-openai'
      ? [
          {
            description: t`Sign in with an app registration from your Azure directory.`,
            id: 'entra',
            title: t`Microsoft Entra ID`,
          },
        ]
      : []),
    {
      description: t`Use an API key from your provider account.`,
      id: 'api-key',
      title: t`${chosenName} API key`,
    },
  ]

  // The same left panel as the form that follows, with this as its first step.
  const steps = [
    { icon: 'tabler:building-store', id: 0, label: t`Provider` },
    { icon: 'tabler:cpu', id: 1, label: t`Model details` },
  ].map((step) => ({ ...step, clickable: false, disabled: step.id > 0 }))

  return (
    <div className='grid min-h-0 flex-1 grid-cols-1 overflow-hidden xl:grid-cols-[290px_1fr]'>
      <aside className='hidden h-full border-r border-gray-3 bg-gray-1/30 px-3.5 pt-7 pb-3 xl:block'>
        <Stepper
          active={0}
          orientation='vertical'
          steps={steps}
          setActive={() => undefined}
        />
      </aside>

      <div className='h-full overflow-y-auto px-4 py-6'>
        <div className='mx-auto flex w-full max-w-3xl flex-col gap-4'>
          <ul className='grid grid-cols-1 gap-2 md:grid-cols-2'>
            {providers.map((p) => {
              const name = p.label
              return (
                <li
                  className='flex items-center gap-3 rounded-lg p-3 transition hover:bg-[var(--gray-2)]'
                  key={p.id}
                >
                  <span className='flex size-9 shrink-0 items-center justify-center rounded-lg border border-[var(--border-default)] bg-surface'>
                    <ProviderIcon className='size-5' icon={p.icon} />
                  </span>
                  <span className='min-w-0 flex-1'>
                    <span className='block truncate text-14 font-semibold text-gray-13'>
                      {p.label}
                    </span>
                    <span className='mt-1 block truncate text-12 text-gray-10'>
                      {isConnected(p, models)
                        ? t`Connected`
                        : p.id === 'azure-openai'
                          ? t`Entra ID or API key`
                          : p.id === 'openrouter' || viaOpenRouter[p.id]
                            ? t`Sign in or API key`
                            : t`API key`}
                    </span>
                  </span>
                  <Button
                    aria-label={t`Connect ${name}`}
                    color='gray'
                    label={t`Connect`}
                    size='sm'
                    variant='outline'
                    onClick={() => setChosen(p)}
                  />
                </li>
              )
            })}
          </ul>
          <div className='border-t border-gray-3 pt-4'>
            <Button
              color='gray'
              label={t`Cancel`}
              variant='outline'
              onClick={onBack}
            />
          </div>
        </div>
      </div>

      <Modal
        opened={chosen != null}
        width={480}
        onClose={() => setChosen(null)}
      >
        {chosen && methods && (
          <div className='space-y-3 p-5'>
            <div className='flex items-center gap-3'>
              <ProviderIcon className='size-6' icon={chosen.icon} />
              <h3 className='flex-1 text-16 font-semibold text-gray-13'>
                {chosen.label}
              </h3>
              <IconButton
                ariaLabel={t`Close`}
                color='gray'
                icon='lucide:x'
                variant='ghost'
                onClick={() => setChosen(null)}
              />
            </div>
            <p className='text-13 text-gray-10'>
              {t`Choose how to connect. You pick the model in the next step.`}
            </p>
            {methods.map((method) => (
              <button
                className='block w-full rounded-lg border border-[var(--border-default)] p-4 text-left transition enabled:hover:bg-[var(--gray-2)] disabled:opacity-50'
                disabled={signingIn}
                key={method.id}
                type='button'
                onClick={() =>
                  method.id === 'oauth'
                    ? void openRouterSignIn(chosen)
                    : pick(
                        chosen,
                        '',
                        method.id === 'entra' ? 'entra' : undefined,
                      )
                }
              >
                <span className='flex items-center gap-2 text-14 font-semibold text-gray-13'>
                  {method.id === 'oauth' && signingIn && (
                    <Icon
                      className='size-4 animate-spin'
                      name='lucide:loader-circle'
                    />
                  )}
                  {method.id === 'oauth' && signingIn
                    ? t`Connecting…`
                    : method.title}
                </span>
                <span className='block text-12 text-gray-10'>
                  {method.description}
                </span>
              </button>
            ))}
          </div>
        )}
      </Modal>
    </div>
  )
}
