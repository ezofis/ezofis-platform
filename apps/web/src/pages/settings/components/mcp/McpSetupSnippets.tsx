import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import Button from '@/components/base/button/Button'
import InputSegmentedControl from '@/components/base/inputs/InputSegmentedControl'
import copyText from './copyText'
import {
  envSnippet,
  MCP_KEY_ENV,
  type McpClient,
  setupSnippet,
} from './mcpModel'
import useMcpSignInUrl from './useMcpSignInUrl'

/**
 * Ready-to-paste setup for Claude Code, Codex and GitHub Copilot. Every snippet
 * reads the key from an environment variable; the key itself is never shown here.
 */
export default function McpSetupSnippets({
  client: picked,
}: {
  /** The assistant already picked in the steps above: then no picker is shown. */
  client?: McpClient
} = {}) {
  const { t } = useLingui()
  const serverUrl = useMcpSignInUrl() ?? undefined
  const options: { id: McpClient; name: string }[] = [
    { id: 'claude', name: t`Claude Code` },
    { id: 'codex', name: t`Codex` },
    { id: 'copilot', name: t`GitHub Copilot (VS Code)` },
  ]
  const [chosen, setChosen] = useState(options[0])
  const client = picked
    ? (options.find((o) => o.id === picked) ?? chosen)
    : chosen
  const where: Record<McpClient, string> = {
    claude: t`Run this in a terminal:`,
    codex: t`Add this to ~/.codex/config.toml:`,
    copilot: t`Add this to .vscode/mcp.json (or your user MCP settings):`,
  }

  return (
    <section aria-label={t`Set up your coding assistant`} className='space-y-3'>
      {picked ? null : (
        <h3 className='text-13 font-semibold text-gray-12'>{t`Set up your coding assistant`}</h3>
      )}
      <p className='text-12 text-gray-10'>
        {t`1. Put your key in the ${MCP_KEY_ENV} environment variable, for example in your shell profile. Never paste the key into a project file: MCP settings files are often committed.`}
      </p>
      <Snippet testId='mcp-snippet-env' text={envSnippet()} />
      {picked ? null : (
        <>
          <p className='text-12 text-gray-10'>{t`2. Connect your assistant.`}</p>
          <InputSegmentedControl
            className='max-w-xl'
            options={options}
            value={client}
            onChange={(o) =>
              setChosen(options.find((x) => x.id === o.id) ?? options[0])
            }
          />
        </>
      )}
      <p className='text-12 text-gray-10'>{where[client.id]}</p>
      <Snippet testId='mcp-snippet' text={setupSnippet(client.id, serverUrl)} />
      {picked ? null : (
        <p className='text-12 text-gray-10'>
          {t`3. Ask your assistant to call ezofis_session first. It tells the assistant who you are and which toolsets it can use.`}
        </p>
      )}
    </section>
  )
}

function Snippet({ testId, text }: { testId: string; text: string }) {
  const { t } = useLingui()
  return (
    <div className='relative'>
      <pre
        className='ez-scrollbar overflow-x-auto rounded-lg border border-gray-4 bg-gray-2 p-3 pr-20 font-mono text-12 whitespace-pre text-gray-12'
        data-testid={testId}
      >
        {text}
      </pre>
      <Button
        className='absolute top-2 right-2'
        color='gray'
        label={t`Copy`}
        size='xs'
        variant='outline'
        onClick={() =>
          void copyText(
            text,
            t`Copied.`,
            t`Copy did not work. Select the text and copy it.`,
          )
        }
      />
    </div>
  )
}
