import { useLingui } from '@lingui/react/macro'
import { useEffect, useRef, useState } from 'react'
import type {
  ConnectedTestResult,
  ConnectedTool,
  ToolsEditorHelp,
} from '@/api/v6/agentTools'
import type { Option } from '@/types/option'
import connectorApi, { type OAuthProviderCode } from '@/api/connector'
import Badge from '@/components/base/Badge'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputText from '@/components/base/inputs/InputText'
import showToast from '@/components/base/toast/showToast'
import {
  cancelSignInTab,
  openSignInTab,
  prepareSignInTab,
  sendSignInTab,
  watchSignInTabResults,
} from '@/lib/connectorOAuthReturn'
import cn from '@/utils/cn'
import type { ToolSaveOutcome } from '../../../hooks/useAgentTools'
import {
  COMING_SYSTEMS,
  connectedToolName,
  newConnectedTool,
  recordRows,
  systemIcon,
} from '../../../utils/agentConnectedToolsModel'
import { masterLabel } from '../../../utils/agentMasters'

interface Props {
  editor: ToolsEditorHelp
  /** The saved tool being edited; null for a new one. */
  original: ConnectedTool | null
  onCancel: () => void
  /** Reloads the tools (and so the list of connections) after a sign-in. */
  onRefresh: () => Promise<void>
  onSave: (tool: ConnectedTool) => Promise<ToolSaveOutcome>
  onTest: (tool: ConnectedTool, value?: string) => Promise<ConnectedTestResult>
}

/**
 * The inline form of a connected-system tool: which system, what it does and for which master, which of the account's
 * connections (or sign in to a new one here), a test with one PO number, then Save. Read only: the tool never changes
 * anything in the connected system.
 */
export default function AgentConnectedToolForm({
  editor,
  original,
  onCancel,
  onRefresh,
  onSave,
  onTest,
}: Props) {
  const { t } = useLingui()
  const systems = editor.systems ?? []
  const masters = editor.masters ?? []
  const connections = editor.connections ?? []
  const [tool, setTool] = useState<ConnectedTool>(
    () =>
      original ??
      newConnectedTool(
        systems,
        masters.map((m) => m.name),
        connections,
      ),
  )
  const [value, setValue] = useState('')
  const [testing, setTesting] = useState(false)
  const [tested, setTested] = useState<ConnectedTestResult | null>(null)
  const [saving, setSaving] = useState(false)
  const [problems, setProblems] = useState<string[]>([])
  const [connecting, setConnecting] = useState(false)
  const system = systems.find((s) => s.code === tool.system)
  const action = system?.actions.find((a) => a.action === tool.action)
  const ofSystem = connections.filter((c) => c.system === tool.system)
  const keyField = action?.key_fields[0] ?? 'PO Number'
  const sysName = system?.name ?? tool.system

  const patch = (change: Partial<ConnectedTool>) => {
    setTested(null)
    setProblems([])
    setTool((prev) => {
      const next = { ...prev, ...change }
      // A new tool is named after its system and master; a saved one keeps its name.
      return original
        ? next
        : { ...next, name: connectedToolName(next.system, next.master) }
    })
  }

  // A sign-in finished in the other tab: reload the connections and choose the new one.
  const toolRef = useRef(tool)
  toolRef.current = tool
  useEffect(
    () =>
      watchSignInTabResults(tool.system, (result) => {
        setConnecting(false)
        if (!result.succeeded) {
          showToast({
            message: result.error || t`The sign-in did not finish.`,
            variant: 'error',
          })
          return
        }
        void onRefresh().then(() => {
          if (result.connectorId) patch({ connection_id: result.connectorId })
        })
        showToast({ message: t`Connection added.`, variant: 'success' })
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [tool.system],
  )

  const addConnection = async () => {
    const tab = openSignInTab() // before any await, or the browser blocks it
    if (!tab) {
      showToast({
        message: t`Allow pop-ups for this site, then click Add connection again.`,
        variant: 'error',
      })
      return
    }
    const signIn = prepareSignInTab(tool.system)
    setConnecting(true)
    const response = await connectorApi.authorizeOAuth({
      name: system?.name ?? tool.system,
      providerCode: tool.system as OAuthProviderCode,
      successRedirectUrl: signIn.successRedirectUrl,
    })
    if (
      response.error ||
      !response.payload ||
      !sendSignInTab(tab, response.payload)
    ) {
      cancelSignInTab(tab, signIn.id)
      setConnecting(false)
      showToast({
        message: response.error || t`Could not start the sign-in.`,
        variant: 'error',
      })
      return
    }
    showToast({
      message: t`Finish signing in in the new tab. The list updates when you're done.`,
      variant: 'info',
    })
  }

  const test = async () => {
    setTesting(true)
    try {
      setTested(await onTest(tool, value.trim()))
    } catch {
      setTested({ error: t`The test could not run. Try again.`, valid: false })
    } finally {
      setTesting(false)
    }
  }

  const save = async () => {
    setSaving(true)
    const out = await onSave(tool)
    setSaving(false)
    if (out.kind === 'invalid')
      setProblems(out.issues.map((i) => i.message).slice(0, 5))
    else if (out.kind === 'conflict')
      setProblems([
        t`Someone else changed this agent. Close this form and open it again.`,
      ])
    else if (out.kind === 'error')
      setProblems([t`The tool could not be saved. Try again.`])
    else onCancel()
  }

  const actionOptions: Option[] = (system?.actions ?? []).map((a) => ({
    id: a.action,
    name: a.label,
  }))
  const masterOptions: Option[] = masters.map((m) => ({
    description: m.description,
    id: m.name,
    name: masterLabel(m.name),
  }))
  const connectionOptions: Option[] = ofSystem.map((c) => ({
    description: c.connected ? t`Signed in` : t`Not signed in`,
    id: c.id,
    name: c.name,
  }))
  const chosen = (options: Option[], id?: null | string) =>
    options.find((o) => o.id === id) ?? null

  return (
    <div
      className='animate-in fade-in flex flex-col gap-4 rounded-lg border border-primary-8 p-4 duration-150'
      data-testid='agent-connected-form'
    >
      <section className='flex flex-col gap-2'>
        <span className='text-12 font-medium text-gray-12'>{t`1. System`}</span>
        <div className='flex flex-wrap gap-2'>
          {systems.map((s) => (
            <button
              aria-pressed={s.code === tool.system}
              data-testid={`agent-connected-system-${s.code}`}
              key={s.code}
              type='button'
              className={cn(
                'flex items-center gap-2 rounded-lg border px-3 py-2 text-13 font-medium transition-colors hover:bg-gray-2 active:scale-[0.98]',
                s.code === tool.system
                  ? 'border-primary-8 bg-primary-2 text-gray-13'
                  : 'border-gray-4 text-gray-12',
              )}
              onClick={() =>
                patch({
                  action: s.actions[0]?.action ?? tool.action,
                  connection_id: connections.find((c) => c.system === s.code)
                    ?.id,
                  system: s.code,
                })
              }
            >
              <Icon className='size-5' name={systemIcon(s.code)} />
              {s.name}
            </button>
          ))}
          {COMING_SYSTEMS.filter(
            (c) => !systems.some((s) => s.code === c.code),
          ).map((c) => (
            <span
              className='flex items-center gap-2 rounded-lg border border-dashed border-gray-4 px-3 py-2 text-13 text-gray-9'
              data-testid={`agent-connected-coming-${c.code}`}
              key={c.code}
            >
              <Icon
                className='size-5 opacity-60 grayscale'
                name={systemIcon(c.code)}
              />
              {c.name}
              <Badge color='gray' label={t`Coming soon`} />
            </span>
          ))}
        </div>
      </section>

      <section className='grid gap-3 sm:grid-cols-2'>
        <InputSelect
          label={t`2. What it does`}
          options={actionOptions}
          value={chosen(actionOptions, tool.action)}
          onChange={(o) => o && patch({ action: String(o.id) })}
        />
        <InputSelect
          description={t`The agent reads this master from ${sysName} instead of its own form or table.`}
          label={t`For`}
          options={masterOptions}
          value={chosen(masterOptions, tool.master)}
          onChange={(o) => o && patch({ master: String(o.id) })}
        />
      </section>

      <section className='flex flex-col gap-2'>
        <div className='flex items-end gap-2'>
          <div className='min-w-0 flex-1'>
            <InputSelect
              label={t`3. Connection`}
              options={connectionOptions}
              value={chosen(connectionOptions, tool.connection_id)}
              placeholder={
                ofSystem.length
                  ? t`Choose a connection`
                  : t`No ${sysName} connection yet`
              }
              onChange={(o) =>
                patch({ connection_id: o ? String(o.id) : null })
              }
            />
          </div>
          <Button
            color='gray'
            data-testid='agent-connected-add-connection'
            icon='lucide:plus'
            label={t`Add connection`}
            loading={connecting}
            size='sm'
            variant='outline'
            onClick={() => void addConnection()}
          />
        </div>
        {tool.connection_id &&
        ofSystem.some((c) => c.id === tool.connection_id && !c.connected) ? (
          <p className='text-11 text-orange-11'>
            {t`This connection is not signed in. Add the connection again to sign in.`}
          </p>
        ) : null}
      </section>

      <section className='flex flex-col gap-2'>
        <span className='text-12 font-medium text-gray-12'>{t`4. Test`}</span>
        <div className='flex items-end gap-2'>
          <div className='min-w-0 flex-1'>
            <InputText
              description={t`Type a ${keyField} that exists in ${sysName}. Nothing is changed there.`}
              placeholder={t`For example 1001`}
              value={value}
              onChange={(v) => {
                setValue(v)
                setTested(null)
              }}
            />
          </div>
          <Button
            color='gray'
            data-testid='agent-connected-test'
            disabled={!tool.connection_id}
            icon='lucide:search'
            label={t`Test`}
            loading={testing}
            size='sm'
            variant='outline'
            onClick={() => void test()}
          />
        </div>
        {tested ? <TestOutcome keyField={keyField} result={tested} /> : null}
      </section>

      {problems.length ? (
        <ul
          className='list-disc ps-5 text-12 text-red-11'
          data-testid='agent-connected-problems'
        >
          {problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      ) : null}

      <div className='flex justify-end gap-2'>
        <Button
          color='gray'
          label={t`Cancel`}
          size='sm'
          variant='outline'
          onClick={onCancel}
        />
        <Button
          data-testid='agent-connected-save'
          label={t`Save`}
          loading={saving}
          size='sm'
          onClick={() => void save()}
        />
      </div>
    </div>
  )
}

/** What the Test button found: the PO's main fields and line count, "not found", or a plain reason. */
function TestOutcome({
  keyField,
  result,
}: {
  keyField: string
  result: ConnectedTestResult
}) {
  const { t } = useLingui()
  if (!result.valid || result.ok === false)
    return (
      <p className='text-12 text-red-11' data-testid='agent-connected-result'>
        {result.error || t`The tool is not valid yet.`}
      </p>
    )
  if (!result.ran)
    return (
      <p className='text-12 text-green-11' data-testid='agent-connected-result'>
        {t`The tool is valid. Type a ${keyField} to look one up.`}
      </p>
    )
  if (!result.found || !result.record)
    return (
      <p className='text-12 text-gray-11' data-testid='agent-connected-result'>
        {t`Not found. The agent would treat this ${keyField} as missing.`}
      </p>
    )
  return (
    <div
      className='flex flex-col gap-1 rounded-lg border border-green-6 bg-green-2 p-3 text-12'
      data-testid='agent-connected-result'
    >
      <span className='font-medium text-green-11'>{t`Found`}</span>
      <dl className='grid grid-cols-[max-content_1fr] gap-x-3 gap-y-0.5'>
        {recordRows(result.record).map(([k, v]) => (
          <div className='contents' key={k}>
            <dt className='text-gray-10'>{k}</dt>
            <dd className='text-gray-12'>{v}</dd>
          </div>
        ))}
        {typeof result.record.lines === 'number' ? (
          <div className='contents'>
            <dt className='text-gray-10'>{t`Lines`}</dt>
            <dd className='text-gray-12'>{result.record.lines}</dd>
          </div>
        ) : null}
      </dl>
    </div>
  )
}
