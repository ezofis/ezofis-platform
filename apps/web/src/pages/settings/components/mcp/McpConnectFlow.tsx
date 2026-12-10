import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import Icon from '@/components/base/icon/Icon'
import cn from '@/utils/cn'
import { type McpClient } from './mcpModel'
import McpMyKeys from './McpMyKeys'
import { Snippet } from './McpSetupSnippets'
import McpStepCard from './McpStepCard'

/**
 * Connecting a coding assistant with a key, in three steps: pick the assistant,
 * make a key and add EZOFIS to it, then check it works. (Connecting Claude by
 * signing in has its own card, shown only where browser sign-in is on.)
 */
export default function McpConnectFlow() {
  const { t } = useLingui()
  const [client, setClient] = useState<McpClient>('claude')

  const assistants: {
    icon: string
    id: McpClient
    name: string
    note: string
  }[] = [
    {
      icon: 'logos:claude-code',
      id: 'claude',
      name: t`Claude Code`,
      note: t`Key · terminal`,
    },
    {
      icon: 'logos:openai-icon',
      id: 'codex',
      name: t`Codex`,
      note: t`Key · config file`,
    },
    {
      icon: 'logos:github-copilot',
      id: 'copilot',
      name: t`GitHub Copilot`,
      note: t`Key · VS Code`,
    },
  ]
  const name = assistants.find((a) => a.id === client)?.name ?? ''

  return (
    <div className='space-y-3' data-testid='mcp-connect-flow'>
      <p className='text-14 leading-5! font-semibold text-gray-12'>
        {t`Connect your coding assistant`}
        <span className='ml-2 text-12 font-normal text-gray-10'>
          {t`· 3 steps · about 2 minutes`}
        </span>
      </p>

      <McpStepCard step={1} title={t`Pick your assistant`} done>
        <div
          aria-label={t`Pick your assistant`}
          className='grid gap-2 sm:grid-cols-3'
          role='radiogroup'
        >
          {assistants.map((a) => (
            <button
              aria-checked={client === a.id}
              key={a.id}
              role='radio'
              type='button'
              className={cn(
                'group flex items-center gap-3 rounded-lg border px-3 py-2.5 text-left transition-all duration-200 hover:-translate-y-px hover:shadow-md active:translate-y-0 active:scale-[0.99]',
                client === a.id
                  ? 'border-primary-9 bg-primary-2 shadow-sm ring-1 ring-primary-9/30'
                  : 'border-gray-4 bg-surface hover:border-primary-5',
              )}
              onClick={() => setClient(a.id)}
            >
              <span className='flex size-9 shrink-0 items-center justify-center rounded-md border border-gray-4 bg-white transition-transform duration-200 group-hover:scale-110'>
                <Icon className='size-5' name={a.icon} />
              </span>
              <span className='min-w-0'>
                <span className='block text-13 font-semibold text-gray-12'>
                  {a.name}
                </span>
                <span className='block text-12 text-gray-10'>{a.note}</span>
              </span>
            </button>
          ))}
        </div>
      </McpStepCard>

      <McpStepCard step={2} title={t`Create a key and add EZOFIS to ${name}`}>
        <McpMyKeys assistant={client} bare />
      </McpStepCard>

      <McpStepCard step={3} title={t`Check it works`}>
        <div className='space-y-1.5'>
          <p className='text-12 text-gray-10'>{t`In ${name}, ask:`}</p>
          <Snippet
            testId='mcp-check-prompt'
            text={t`Call ezofis_session and tell me who I am.`}
          />
        </div>
        <p className='text-12 text-gray-10'>
          {t`It should answer with your name and the toolsets you can use.`}
        </p>
      </McpStepCard>
    </div>
  )
}
