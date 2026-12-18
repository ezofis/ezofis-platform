import { useLingui } from '@lingui/react/macro'
import { type ReactNode, useState } from 'react'
import {
  mcpApi,
  mcpKeys,
  type McpKeyScope,
  type McpStatus,
  toMcpError,
} from '@/api/v6/mcp'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import Icon from '@/components/base/icon/Icon'
import InputSegmentedControl from '@/components/base/inputs/InputSegmentedControl'
import showToast from '@/components/base/toast/showToast'
import { queryClient } from '@/lib/tanstack-query/queryClient'
import copyText from '@/pages/settings/components/mcp/copyText'
import {
  envSnippet,
  MCP_KEY_ENV,
  MCP_SERVER_URL,
} from '@/pages/settings/components/mcp/mcpModel'
import { Snippet } from '@/pages/settings/components/mcp/McpSetupSnippets'
import useMcpLabels from '@/pages/settings/components/mcp/useMcpLabels'
import cn from '@/utils/cn'
import type useMcpConnections from './useMcpConnections'
import {
  MCP_TOOLS,
  mcpOneClickLink,
  type McpTool,
  type McpToolId,
  mcpToolSnippet,
  namesTool,
} from './mcpTools'

/** A key made in the pop-up lives 30 days; longer ones are made in Settings › MCP. */
const KEY_DAYS = 30
const CHECK_PROMPT =
  'Use EZOFIS to create an AP workflow with an invoice-capture agent, a folder for approved invoices and a table to track exceptions. Show me the plan first.'

/**
 * The Connect area: pick a tool, add EZOFIS to it (browser sign-in first, or an MCP key),
 * then check it works.
 */
export default function McpPanelConnect({
  admin,
  connections,
  status,
  onManageKeys,
}: {
  /** The Admin's MCP on/off row, shown first. */
  admin: ReactNode
  connections: ReturnType<typeof useMcpConnections>
  status: McpStatus
  onManageKeys: () => void
}) {
  const { t } = useLingui()
  const [toolId, setToolId] = useState<McpToolId>('claude-code')
  const tool = MCP_TOOLS.find((x) => x.id === toolId) ?? MCP_TOOLS[0]
  const toolName = tool.name
  const signInOk = tool.signIn && status.signIn
  // Browser sign-in is the only way shown; a key is the fallback where sign-in is not on.
  const useKey = !signInOk
  const [check, setCheck] = useState<'busy' | 'idle' | 'none' | 'ok'>('idle')
  const [checkName, setCheckName] = useState('')
  const url = status.serverUrl ?? MCP_SERVER_URL

  const pick = (id: McpToolId) => {
    // A second click on the picked tool opens its full set-up in Settings › MCP.
    if (id === toolId) {
      onManageKeys()
      return
    }
    setToolId(id)
    setCheck('idle')
  }

  const runCheck = async () => {
    setCheck('busy')
    const fresh = await connections.refetch()
    // A call in the last 15 minutes counts as "it works".
    const recent = fresh
      .filter(
        (c) =>
          c.lastUsedAt &&
          Date.now() - new Date(c.lastUsedAt).getTime() < 15 * 60_000,
      )
      .sort((a, b) => (b.lastUsedAt ?? '').localeCompare(a.lastUsedAt ?? ''))
    if (recent[0]) {
      setCheckName(recent[0].name)
      setCheck('ok')
    } else setCheck('none')
  }

  const where: Record<McpToolId, string> = {
    'chatgpt': t`In ChatGPT, add a custom connector, paste this address, then sign in.`,
    'claude': t`In Claude, open Settings › Connectors › Add custom connector, paste this address, then click Connect and sign in.`,
    'claude-code': useKey
      ? t`Run this in your project folder.`
      : t`Run this in your project folder, then type /mcp and sign in.`,
    'codex': t`Add this to ~/.codex/config.toml, and put your key in ${MCP_KEY_ENV}.`,
    'cursor': t`Add this to .cursor/mcp.json in your project.`,
    'other': t`Add this to your MCP client's settings. Most clients use this same JSON.`,
  }

  // The one-line descriptions of the team's prototype.
  const desc: Record<McpToolId, string> = {
    'chatgpt': t`Plus or Pro connectors`,
    'claude': t`Chat and Cowork`,
    'claude-code': t`Terminal coding agent`,
    'codex': t`OpenAI coding agent`,
    'cursor': t`AI code editor`,
    'other': t`Muse, Grok Bot and more`,
  }

  return (
    <div className='space-y-4'>
      {admin}
      <section>
        <div
          aria-label={t`Choose your tool`}
          className='grid grid-cols-2 items-stretch gap-3 sm:grid-cols-3'
          role='radiogroup'
        >
          {MCP_TOOLS.map((x) => (
            <ToolTile
              connected={connections.used.some((c) => namesTool(x, c.name))}
              desc={desc[x.id]}
              key={x.id}
              selected={x.id === toolId}
              tool={x}
              unavailable={!x.key && !status.signIn}
              onPick={() => pick(x.id)}
              onSetUp={onManageKeys}
            />
          ))}
        </div>
      </section>

      <Step n={2} title={t`Add EZOFIS to ${toolName}`}>
        {!tool.key && !status.signIn ? (
          <p className='rounded-md border border-gray-4 bg-gray-2 p-3 text-12 text-gray-11'>
            {t`${toolName} connects by browser sign-in, which is not on for this site yet. Pick a tool that uses a key, such as Claude Code.`}
          </p>
        ) : (
          <div className='space-y-3'>
            {!useKey && tool.oneClick ? (
              <>
                <div className='space-y-2 rounded-lg border border-dashed border-primary-6 bg-primary-2 p-3'>
                  <p className='text-12 text-gray-11'>
                    {t`This opens ${toolName} with EZOFIS filled in. You sign in once.`}
                  </p>
                  <a
                    className='flex h-8 w-full items-center justify-center gap-2 rounded-md bg-primary-9 text-13 font-medium text-white transition-colors hover:bg-primary-10 active:scale-[0.98]'
                    href={mcpOneClickLink(tool.oneClick, url)}
                  >
                    <Icon className='size-4' name={tool.icon} />
                    {t`Add to Cursor`}
                  </a>
                </div>
                <p className='text-center text-12 text-gray-10'>{t`or paste it yourself`}</p>
              </>
            ) : null}

            {useKey ? (
              <PopupKey
                readOnlyOnly={status.readOnlyKeys}
                toolName={tool.name}
                onManage={onManageKeys}
              />
            ) : null}

            <p className='text-12 text-gray-11'>{where[tool.id]}</p>
            <Snippet
              testId='mcp-topbar-snippet'
              text={mcpToolSnippet(tool.id, url, useKey)}
              iconOnly
            />
            <div className='flex items-center gap-2 rounded-md border border-gray-3 bg-gray-1 py-1 pr-1 pl-3 font-mono text-12'>
              <span className='flex min-w-0 flex-1 items-baseline gap-2'>
                <span className='font-sans text-11 text-gray-10'>{t`Server`}</span>
                <span className='min-w-0 flex-1 truncate'>{url}</span>
              </span>
              <IconButton
                ariaLabel={t`Copy`}
                color='gray'
                icon='lucide:copy'
                size='sm'
                tooltip={t`Copy`}
                variant='ghost'
                onClick={() =>
                  void copyText(url, t`Copied.`, t`Copy did not work.`)
                }
              />
            </div>
          </div>
        )}
      </Step>

      <Step
        done={check === 'ok'}
        n={3}
        title={t`Try after connecting`}
        trailing={
          <Button
            color='gray'
            icon='lucide:copy'
            label={t`Copy prompt`}
            size='xs'
            variant='outline'
            onClick={() =>
              void copyText(
                CHECK_PROMPT,
                t`Copied.`,
                t`Copy did not work. Select the text and copy it.`,
              )
            }
          />
        }
      >
        <div className='space-y-3'>
          <div className='rounded-lg border border-gray-4 bg-gray-2 p-3'>
            <p
              className='text-13 leading-5 text-gray-12'
              data-testid='mcp-topbar-check-prompt'
            >
              {`“${CHECK_PROMPT}”`}
            </p>
          </div>
          <div className='flex flex-wrap items-center justify-between gap-2'>
            <span className='text-12 text-gray-10'>{t`Ask your tool first, then check.`}</span>
            <Button
              icon='lucide:refresh-cw'
              label={t`Check connection`}
              loading={check === 'busy'}
              size='sm'
              onClick={() => void runCheck()}
            />
          </div>
          {check === 'ok' ? (
            <p
              className='rounded-md bg-green-2 px-3 py-2 text-12 text-green-11'
              role='status'
            >
              {t`Connected. ${checkName} used EZOFIS in the last few minutes.`}
            </p>
          ) : check === 'none' ? (
            <p
              className='rounded-md bg-orange-2 px-3 py-2 text-12 text-orange-11'
              role='status'
            >
              {t`No call from your tool yet. Ask it the question above, then check again.`}
            </p>
          ) : null}
        </div>
      </Step>
    </div>
  )
}

/**
 * Makes an MCP key right in the pop-up. The secret lives only in this component's state
 * and is shown once; it is never cached, stored or logged (like Settings › MCP).
 */
function PopupKey({
  readOnlyOnly,
  toolName,
  onManage,
}: {
  readOnlyOnly: boolean
  toolName: string
  onManage: () => void
}) {
  const { t } = useLingui()
  const labels = useMcpLabels()
  const scopes: { id: McpKeyScope; name: string }[] = readOnlyOnly
    ? [{ id: 'mcp-read', name: t`Read only` }]
    : [
        { id: 'mcp-read', name: t`Read only` },
        { id: 'mcp', name: t`Read and write` },
      ]
  const [scope, setScope] = useState(scopes[0])
  const [busy, setBusy] = useState(false)
  const [secret, setSecret] = useState<null | string>(null)

  // A plain call, not useMutation: the mutation cache would keep the secret.
  const create = async () => {
    setBusy(true)
    try {
      const today = new Date().toISOString().slice(0, 10)
      const { apiKey } = await mcpApi.createMyKey({
        daysValid: KEY_DAYS,
        name: `${toolName} · ${today}`,
        scope: scope.id,
      })
      setSecret(apiKey)
      void queryClient.invalidateQueries({ queryKey: mcpKeys.myKeys })
    } catch (e) {
      const err = toMcpError(e)
      showToast({
        message: labels.error(
          err.code,
          err.serverMessage || t`The key could not be created. Try again.`,
        ),
        variant: 'error',
      })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className='space-y-3'>
      {secret ? (
        <div
          className='space-y-2 rounded-lg border border-green-6 bg-green-2 p-3'
          role='status'
        >
          <p className='text-12 text-green-11'>
            {t`Your new key. Copy it now and put it in ${MCP_KEY_ENV}, not in a project file. You won't see it again.`}
          </p>
          <div className='flex items-center gap-2'>
            <code className='min-w-0 flex-1 truncate rounded-md border border-green-6 bg-surface px-2 py-1.5 font-mono text-12 text-gray-12'>
              {secret}
            </code>
            <IconButton
              ariaLabel={t`Copy key`}
              color='gray'
              icon='lucide:copy'
              size='sm'
              tooltip={t`Copy key`}
              variant='ghost'
              onClick={() =>
                void copyText(secret, t`Key copied.`, t`Copy did not work.`)
              }
            />
          </div>
        </div>
      ) : (
        <div className='flex flex-wrap items-center gap-2'>
          <InputSegmentedControl
            className='min-w-0 flex-1'
            options={scopes}
            value={scope}
            onChange={(o) =>
              setScope(scopes.find((s) => s.id === o.id) ?? scopes[0])
            }
          />
          <Button
            icon='lucide:key-round'
            label={t`Create key`}
            loading={busy}
            size='sm'
            onClick={() => void create()}
          />
        </div>
      )}
      <p className='pt-1 text-12 text-gray-11'>
        {t`Create a key, then set it in your terminal:`}
      </p>
      <Snippet testId='mcp-topbar-env' text={envSnippet()} iconOnly />
      <p className='text-12 text-gray-10'>
        {t`Keys from here last ${KEY_DAYS} days.`}{' '}
        <button
          className='font-medium text-primary-11 hover:underline'
          type='button'
          onClick={onManage}
        >
          {t`Manage keys in Settings › MCP`}
        </button>
      </p>
    </div>
  )
}

function Step({
  children,
  done,
  n,
  title,
  trailing,
}: {
  children: ReactNode
  done?: boolean
  n: number
  title: string
  /** Shown on the right of the heading row. */
  trailing?: ReactNode
}) {
  return (
    <section className='space-y-2 border-t border-gray-4 pt-4'>
      <div className='flex items-center justify-between gap-2'>
        <h3 className='flex min-w-0 items-center gap-2 text-13 font-semibold text-gray-12'>
          <span
            className={cn(
              'flex size-5 shrink-0 items-center justify-center rounded-full text-11',
              done ? 'bg-green-9 text-white' : 'bg-primary-3 text-primary-11',
            )}
          >
            {done ? <Icon className='size-3' name='lucide:check' /> : n}
          </span>
          {title}
        </h3>
        {trailing}
      </div>
      {children}
    </section>
  )
}

function ToolTile({
  connected,
  desc,
  selected,
  tool,
  unavailable,
  onPick,
  onSetUp,
}: {
  connected: boolean
  desc: string
  selected: boolean
  tool: McpTool
  unavailable: boolean
  onPick: () => void
  /** Opens Settings › MCP › Connect. */
  onSetUp: () => void
}) {
  const { t } = useLingui()
  return (
    <div
      className={cn(
        'flex h-full flex-col justify-between gap-3 rounded-xl border p-3 text-left transition-all duration-150 hover:-translate-y-px hover:border-primary-6',
        selected
          ? 'border-primary-9 bg-primary-2 ring-1 ring-primary-9'
          : 'border-gray-3 bg-surface',
      )}
    >
      <button
        aria-checked={selected}
        className='flex w-full flex-col gap-2 text-left active:scale-[0.98]'
        role='radio'
        type='button'
        onClick={onPick}
      >
        <span className='flex items-center gap-2.5'>
          <span className='flex size-8 shrink-0 items-center justify-center rounded-lg border border-gray-3 bg-surface'>
            <Icon className='size-4' name={tool.icon} />
          </span>
          <span className='min-w-0 flex-1 text-13 leading-4 font-semibold text-gray-12'>
            {tool.short}
          </span>
        </span>
        <span className='text-12 leading-4 text-gray-11'>{desc}</span>
      </button>
      {connected ? (
        <span className='inline-flex items-center gap-1.5 text-12 leading-4 font-medium text-green-11'>
          <span className='size-1.5 rounded-full bg-green-9' />
          {t`Connected`}
        </span>
      ) : unavailable ? (
        <span className='text-12 leading-4 text-gray-10'>{t`Needs sign-in`}</span>
      ) : (
        <button
          className='group inline-flex items-center gap-1 self-start rounded text-12 leading-4 font-medium text-primary-11 transition-colors hover:underline active:scale-[0.97]'
          type='button'
          onClick={onSetUp}
        >
          {t`Ready · Set up`}
          <Icon
            className='size-3 transition-transform group-hover:translate-x-0.5'
            name='lucide:arrow-right'
          />
        </button>
      )}
    </div>
  )
}
