import { useLingui } from '@lingui/react/macro'
import { useEffect, useState } from 'react'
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
import InputCheckbox from '@/components/base/inputs/InputCheckbox'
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
  actionsForMaster,
  COMING_SYSTEMS,
  type ConnectedPlan,
  connectedToolName,
  fillableMasters,
  keyFieldExample,
  planConnectedSave,
  recordRows,
  systemIcon,
} from '../../../utils/agentConnectedToolsModel'
import { masterLabel } from '../../../utils/agentMasters'

interface Props {
  editor: ToolsEditorHelp
  /** The agent's saved connected-system tools (the form shows and saves all of one system's masters together). */
  existing: ConnectedTool[]
  /** The saved tool that was opened; null for a new one. */
  original: ConnectedTool | null
  onCancel: () => void
  /** Reloads the tools (and so the list of connections) after a sign-in. */
  onRefresh: () => Promise<void>
  onSave: (plan: ConnectedPlan) => Promise<ToolSaveOutcome>
  onTest: (tool: ConnectedTool, value?: string) => Promise<ConnectedTestResult>
}

/**
 * The inline form of a connected-system tool: which system, which of the agent's masters it reads (ticks: PO master, vendor
 * master), which of the account's connections (or sign in to a new one here), a test per master, then Save. Each ticked
 * master is saved as its own tool. Read only: nothing is ever changed in the connected system.
 */
export default function AgentConnectedToolForm({
  editor,
  existing,
  original,
  onCancel,
  onRefresh,
  onSave,
  onTest,
}: Props) {
  const { t } = useLingui()
  const systems = editor.systems ?? []
  const masters = (editor.masters ?? []).map((m) => m.name)
  const connections = editor.connections ?? []
  const [systemCode, setSystemCode] = useState(
    original?.system ?? systems[0]?.code ?? 'QUICKBOOKS',
  )
  const system = systems.find((s) => s.code === systemCode)
  const fillable = fillableMasters(system, masters)
  const ofSystem = connections.filter((c) => c.system === systemCode)
  const mine = existing.filter((x) => x.system === systemCode)
  const [connectionId, setConnectionId] = useState<null | string>(
    () =>
      original?.connection_id ??
      mine.find((x) => x.connection_id)?.connection_id ??
      (ofSystem.find((c) => c.connected) ?? ofSystem[0])?.id ??
      null,
  )
  const [ticked, setTicked] = useState<string[]>(() => {
    const saved = mine.map((x) => x.master).filter((m) => fillable.includes(m))
    return saved.length ? saved : fillable.slice(0, 1)
  })
  const [values, setValues] = useState<Record<string, string>>({})
  const [testing, setTesting] = useState<null | string>(null)
  const [tested, setTested] = useState<
    Record<string, ConnectedTestResult | undefined>
  >({})
  const [saving, setSaving] = useState(false)
  const [problems, setProblems] = useState<string[]>([])
  const [connecting, setConnecting] = useState(false)
  /** The name of the new connection, asked before the sign-in tab opens; null = the box is closed. */
  const [newName, setNewName] = useState<null | string>(null)
  const sysName = system?.name ?? systemCode
  const otherMasters = masters
    .filter((m) => !fillable.includes(m))
    .map(masterLabel)
    .join(', ')

  const changed = () => {
    setTested({})
    setProblems([])
  }

  // A sign-in finished in the other tab: reload the connections and choose the new one.
  useEffect(
    () =>
      watchSignInTabResults(systemCode, (result) => {
        setConnecting(false)
        if (!result.succeeded) {
          showToast({
            message: result.error || t`The sign-in did not finish.`,
            variant: 'error',
          })
          return
        }
        void onRefresh().then(() => {
          if (result.connectorId) {
            changed()
            setConnectionId(result.connectorId)
          }
        })
        showToast({ message: t`Connection added.`, variant: 'success' })
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [systemCode],
  )

  /** "Add connection": ask the name first, so two connections of one system can be told apart. */
  const askName = () => {
    const taken = new Set(ofSystem.map((c) => c.name.trim().toLowerCase()))
    let name = sysName
    for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${sysName} ${n}`
    setNewName(name)
  }

  const addConnection = async (name: string) => {
    const tab = openSignInTab() // before any await, or the browser blocks it: Continue is the click that opens it
    if (!tab) {
      showToast({
        message: t`Allow pop-ups for this site, then click Add connection again.`,
        variant: 'error',
      })
      return
    }
    const signIn = prepareSignInTab(systemCode)
    setConnecting(true)
    setNewName(null)
    const response = await connectorApi.authorizeOAuth({
      name: name.trim() || sysName,
      providerCode: systemCode as OAuthProviderCode,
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

  /** The tool one ticked master would be saved as (used by its Test). */
  const toolFor = (master: string): ConnectedTool => {
    const old = mine.find((x) => x.master === master)
    return {
      action: actionsForMaster(system, master)[0]?.action ?? '',
      connection_id: connectionId,
      enabled: true,
      master,
      name: old?.name ?? connectedToolName(systemCode, master),
      system: systemCode,
    }
  }

  const test = async (master: string) => {
    setTesting(master)
    try {
      const result = await onTest(
        toolFor(master),
        (values[master] ?? '').trim(),
      )
      setTested((prev) => ({ ...prev, [master]: result }))
    } catch {
      setTested((prev) => ({
        ...prev,
        [master]: {
          error: t`The test could not run. Try again.`,
          valid: false,
        },
      }))
    } finally {
      setTesting(null)
    }
  }

  const save = async () => {
    if (!system) return
    setSaving(true)
    const out = await onSave(
      planConnectedSave({ connectionId, existing, system, ticked }),
    )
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

  const toggle = (master: string, on: boolean) => {
    changed()
    setTicked((prev) =>
      on
        ? fillable.filter((m) => m === master || prev.includes(m))
        : prev.filter((m) => m !== master),
    )
  }

  const connectionOptions: Option[] = ofSystem.map((c) => ({
    description: c.connected ? t`Signed in` : t`Not signed in`,
    id: c.id,
    name: c.name,
  }))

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
              aria-pressed={s.code === systemCode}
              data-testid={`agent-connected-system-${s.code}`}
              key={s.code}
              type='button'
              className={cn(
                'flex items-center gap-2 rounded-lg border px-3 py-2 text-13 font-medium transition-colors hover:bg-gray-2 active:scale-[0.98]',
                s.code === systemCode
                  ? 'border-primary-8 bg-primary-2 text-gray-13'
                  : 'border-gray-4 text-gray-12',
              )}
              onClick={() => {
                if (s.code === systemCode) return
                changed()
                setSystemCode(s.code)
                setConnectionId(
                  connections.find((c) => c.system === s.code)?.id ?? null,
                )
                setTicked(fillableMasters(s, masters).slice(0, 1))
              }}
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

      <section
        className='flex flex-col gap-2'
        data-testid='agent-connected-masters'
      >
        <span className='text-12 font-medium text-gray-12'>
          {t`2. Read from ${sysName}`}
        </span>
        <p className='text-11 text-gray-10'>
          {t`Tick the masters the agent should read live from ${sysName} instead of its own form or table.`}
        </p>
        {fillable.length ? (
          <div className='flex flex-col gap-2'>
            {fillable.map((m) => {
              const a = actionsForMaster(system, m)[0]
              const by = a?.key_fields.join(t` or `) ?? ''
              const what = a?.label ?? ''
              return (
                <InputCheckbox
                  checked={ticked.includes(m)}
                  data-testid={`agent-connected-master-${m}`}
                  description={t`${what}, by ${by}`}
                  key={m}
                  label={masterLabel(m)}
                  onChange={(on) => toggle(m, on)}
                />
              )
            })}
          </div>
        ) : (
          <p
            className='text-11 text-orange-11'
            data-testid='agent-connected-no-action'
          >
            {t`This agent has no master that ${sysName} can fill yet.`}
          </p>
        )}
        {otherMasters ? (
          <p className='text-11 text-gray-10'>
            {t`Not from ${sysName} yet: ${otherMasters}. They keep their own form or table.`}
          </p>
        ) : null}
      </section>

      <section className='flex flex-col gap-2'>
        <div className='flex items-end gap-2'>
          <div className='min-w-0 flex-1'>
            <InputSelect
              label={t`3. Connection`}
              options={connectionOptions}
              placeholder={
                ofSystem.length
                  ? t`Choose a connection`
                  : t`No ${sysName} connection yet`
              }
              value={
                connectionOptions.find((o) => o.id === connectionId) ?? null
              }
              onChange={(o) => {
                changed()
                setConnectionId(o ? String(o.id) : null)
              }}
            />
          </div>
          <Button
            color='gray'
            data-testid='agent-connected-add-connection'
            disabled={newName !== null}
            icon='lucide:plus'
            label={t`Add connection`}
            loading={connecting}
            size='sm'
            variant='outline'
            onClick={askName}
          />
        </div>
        {newName !== null ? (
          <div
            className='flex items-end gap-2 rounded-lg border border-gray-4 bg-gray-2 p-3'
            data-testid='agent-connected-new-connection'
          >
            <div className='min-w-0 flex-1'>
              <InputText
                description={t`For example ${sysName} – Sandbox or ${sysName} – Live. You can tell your connections apart by this name.`}
                label={t`Connection name`}
                value={newName}
                autoFocus
                onChange={(v) => setNewName(v.slice(0, 100))}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && newName.trim())
                    void addConnection(newName)
                  if (e.key === 'Escape') setNewName(null)
                }}
              />
            </div>
            <Button
              color='gray'
              label={t`Cancel`}
              size='sm'
              variant='outline'
              onClick={() => setNewName(null)}
            />
            <Button
              data-testid='agent-connected-continue-sign-in'
              disabled={!newName.trim()}
              label={t`Continue to sign in`}
              size='sm'
              onClick={() => void addConnection(newName)}
            />
          </div>
        ) : null}
        {connectionId &&
        ofSystem.some((c) => c.id === connectionId && !c.connected) ? (
          <p className='text-11 text-orange-11'>
            {t`This connection is not signed in. Add the connection again to sign in.`}
          </p>
        ) : null}
      </section>

      {ticked.length ? (
        <section className='flex flex-col gap-3'>
          <span className='text-12 font-medium text-gray-12'>{t`4. Test`}</span>
          {ticked.map((m) => {
            const keyField =
              actionsForMaster(system, m)[0]?.key_fields[0] ?? 'PO Number'
            const example = keyFieldExample(keyField)
            const master = masterLabel(m)
            return (
              <div className='flex flex-col gap-2' key={m}>
                <div className='flex items-end gap-2'>
                  <div className='min-w-0 flex-1'>
                    <InputText
                      description={t`Type a ${keyField} that exists in ${sysName}. Nothing is changed there.`}
                      label={master}
                      placeholder={t`For example ${example}`}
                      value={values[m] ?? ''}
                      onChange={(v) => {
                        setValues((prev) => ({ ...prev, [m]: v }))
                        setTested((prev) => ({ ...prev, [m]: undefined }))
                      }}
                    />
                  </div>
                  <Button
                    color='gray'
                    data-testid={`agent-connected-test-${m}`}
                    disabled={!connectionId || testing !== null}
                    icon='lucide:search'
                    label={t`Test`}
                    loading={testing === m}
                    size='sm'
                    variant='outline'
                    onClick={() => void test(m)}
                  />
                </div>
                {tested[m] ? (
                  <TestOutcome keyField={keyField} result={tested[m]} />
                ) : null}
              </div>
            )
          })}
        </section>
      ) : null}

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

      <div className='flex items-center justify-end gap-2'>
        {!ticked.length && fillable.length ? (
          <span className='me-auto text-11 text-gray-10'>
            {t`Tick at least one master, or delete the tool from the list.`}
          </span>
        ) : null}
        <Button
          color='gray'
          label={t`Cancel`}
          size='sm'
          variant='outline'
          onClick={onCancel}
        />
        <Button
          data-testid='agent-connected-save'
          disabled={!ticked.length || !system}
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
