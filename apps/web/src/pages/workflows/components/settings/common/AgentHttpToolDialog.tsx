import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import type {
  HttpAuthType,
  HttpMethod,
  HttpResultField,
  HttpTool,
  ToolIssue,
  ToolsEditorHelp,
  ToolTestResult,
  ValueType,
} from '@/api/v6/agentTools'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputSwitch from '@/components/base/inputs/InputSwitch'
import InputText from '@/components/base/inputs/InputText'
import InputTextarea from '@/components/base/inputs/InputTextarea'
import Modal from '@/components/base/Modal'
import type { ToolSaveOutcome } from '../../../hooks/useAgentTools'
import {
  emptyHttpTool,
  headersToText,
  HTTP_LIMITS,
  httpProblems,
  linesOf,
  newResultField,
  textToHeaders,
} from '../../../utils/agentConnectorToolsModel'
import { TYPE_LABELS } from '../../../utils/agentToolsModel'
import AgentConnectorTester from './AgentConnectorTester'
import AgentToolInputs from './AgentToolInputs'

interface Props {
  editor: ToolsEditorHelp
  /** The administrator allowed the Test button to call the real service. */
  liveEnabled: boolean
  opened: boolean
  /** The tool being edited; null creates a new one. */
  original: HttpTool | null
  required: boolean
  onClose: () => void
  onSave: (tool: HttpTool, required: boolean) => Promise<ToolSaveOutcome>
  onTest: (
    tool: HttpTool,
    inputs?: Record<string, unknown>,
    go?: boolean,
  ) => Promise<ToolTestResult>
}

const METHODS: HttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH']
const AUTH_TYPES: Array<{ id: HttpAuthType | 'none'; name: string }> = [
  { id: 'none', name: 'No secret' },
  { id: 'bearer', name: 'Bearer token (Authorization header)' },
  { id: 'header', name: 'A header' },
  { id: 'query', name: 'A query parameter' },
]

/**
 * Create or edit a web-service tool: the address the agent may call, the hosts it is allowed to reach, the values it hands over, the saved
 * secret to use (by name, never typed here) and how to read the answer. The agent can only call what is written here.
 */
export default function AgentHttpToolDialog({
  editor,
  liveEnabled,
  opened,
  original,
  required: requiredNow,
  onClose,
  onSave,
  onTest,
}: Props) {
  const { t } = useLingui()
  const [tool, setTool] = useState<HttpTool>(() => original ?? emptyHttpTool())
  const [hosts, setHosts] = useState((original?.allowed_hosts ?? []).join('\n'))
  const [headers, setHeaders] = useState(headersToText(original?.headers))
  const [body, setBody] = useState(
    original?.body == null ? '' : JSON.stringify(original.body, null, 2),
  )
  const [bodyError, setBodyError] = useState('')
  const [required, setRequired] = useState(requiredNow)
  const [busy, setBusy] = useState(false)
  const [issues, setIssues] = useState<ToolIssue[]>([])
  const [message, setMessage] = useState('')
  const [showProblems, setShowProblems] = useState(false)
  const patch = (p: Partial<HttpTool>) => setTool((prev) => ({ ...prev, ...p }))

  /** The tool as it would be saved, from the text boxes. */
  const built = (): { error?: string; tool: HttpTool } => {
    let parsed: unknown = null
    if (body.trim()) {
      try {
        parsed = JSON.parse(body)
      } catch {
        return { error: t`The body must be valid JSON.`, tool }
      }
    }
    const h = textToHeaders(headers)
    return {
      tool: {
        ...tool,
        allowed_hosts: linesOf(hosts).map((x) => x.toLowerCase()),
        body: parsed,
        headers: Object.keys(h).length ? h : undefined,
      },
    }
  }

  const current = built()
  const problems = [
    ...(current.error ? [current.error] : []),
    ...httpProblems(current.tool),
  ]
  const typeOptions = (
    ['string', 'number', 'integer', 'boolean'] as ValueType[]
  ).map((v) => ({ id: v, name: TYPE_LABELS[v] }))
  const connectors = editor.connectors ?? []
  const connector = connectors.find(
    (c) => c.name === tool.auth?.secret.connector,
  )
  const authType = tool.auth?.type ?? 'none'
  const setResult = (i: number, p: Partial<HttpResultField>) =>
    patch({ result: tool.result.map((x, j) => (j === i ? { ...x, ...p } : x)) })

  const save = async () => {
    setShowProblems(true)
    setMessage('')
    setIssues([])
    setBodyError(current.error ?? '')
    if (problems.length) return
    setBusy(true)
    const out = await onSave(current.tool, required)
    setBusy(false)
    if (out.kind === 'saved') onClose()
    else if (out.kind === 'invalid') setIssues(out.issues)
    else if (out.kind === 'conflict')
      setMessage(
        t`Someone else changed this agent. Close this window, reload, and try again.`,
      )
    else setMessage(t`Saving failed. Try again.`)
  }

  return (
    <Modal
      closeOnInteractOutside={false}
      opened={opened}
      width={760}
      onClose={onClose}
    >
      <div
        className='max-h-[85vh] space-y-4 overflow-y-auto p-5'
        data-testid='http-dialog'
      >
        <div>
          <div className='text-15 font-medium text-gray-12'>
            {original ? t`Edit web service` : t`New web service`}
          </div>
          <p className='text-12 text-gray-10'>{t`The agent can call this one address, on the hosts you allow, with the values it hands over. Passwords and keys are never typed here: pick one that is saved in the connector settings.`}</p>
        </div>

        <InputText
          description={t`What the agent calls it: lowercase letters, digits and underscores, for example exchange_rate.`}
          label={t`Tool name`}
          value={tool.name}
          onChange={(name) => patch({ name })}
        />
        <InputText
          description={t`How the run record names it: "Called the ...". For example exchange-rate service.`}
          label={t`Plain name`}
          value={tool.label ?? ''}
          onChange={(label) => patch({ label })}
        />
        <InputTextarea
          description={t`The agent reads this to decide when to call the service. Say what it takes and what it gives.`}
          label={t`What it does`}
          minRows={2}
          value={tool.description}
          onChange={(description) => patch({ description })}
        />

        <AgentToolInputs
          inputs={tool.inputs}
          onChange={(inputs) => patch({ inputs })}
        />

        <section className='space-y-2' data-testid='http-request'>
          <div className='text-13 font-medium text-gray-12'>{t`The request`}</div>
          <div className='flex items-end gap-2'>
            <div className='w-32'>
              <InputSelect
                label={t`Method`}
                options={METHODS.map((m) => ({ id: m, name: m }))}
                rightSectionIcon='lucide:chevrons-up-down'
                value={{ id: tool.method, name: tool.method }}
                onChange={(v) => v && patch({ method: v.id as HttpMethod })}
              />
            </div>
            <div className='flex-1'>
              <InputText
                description={t`Write the host out. Use {{name}} for a value the agent hands over, in the path or the query only.`}
                label={t`Address`}
                value={tool.url}
                onChange={(url) => patch({ url })}
              />
            </div>
          </div>
          <InputTextarea
            description={t`One host per line, for example api.example.org or *.example.org. The tool can only call these hosts, and never an internal address.`}
            label={t`Allowed hosts`}
            minRows={2}
            value={hosts}
            onChange={setHosts}
          />
          <InputTextarea
            description={t`Optional. One per line as Name: value. Keys and passwords do not go here.`}
            label={t`Headers`}
            minRows={2}
            value={headers}
            onChange={setHeaders}
          />
          {tool.method !== 'GET' ? (
            <InputTextarea
              description={t`Optional JSON. Use "{{name}}" inside text for a value the agent hands over.`}
              error={bodyError || undefined}
              label={t`Body`}
              minRows={3}
              value={body}
              onChange={setBody}
            />
          ) : null}
        </section>

        <section className='space-y-2' data-testid='http-secret'>
          <div className='text-13 font-medium text-gray-12'>{t`Saved secret`}</div>
          <div className='flex flex-wrap items-end gap-2'>
            <div className='w-64'>
              <InputSelect
                label={t`Use the secret as`}
                options={AUTH_TYPES}
                rightSectionIcon='lucide:chevrons-up-down'
                value={AUTH_TYPES.find((a) => a.id === authType) ?? null}
                onChange={(v) =>
                  v &&
                  patch({
                    auth:
                      v.id === 'none'
                        ? null
                        : {
                            name:
                              v.id === 'bearer'
                                ? undefined
                                : (tool.auth?.name ?? ''),
                            secret: tool.auth?.secret ?? {
                              connector: '',
                              field: '',
                            },
                            type: v.id as HttpAuthType,
                          },
                  })
                }
              />
            </div>
            {tool.auth ? (
              <>
                <div className='w-56'>
                  <InputSelect
                    label={t`Connector`}
                    rightSectionIcon='lucide:chevrons-up-down'
                    options={connectors.map((c) => ({
                      id: c.name,
                      name: c.name,
                    }))}
                    value={
                      tool.auth.secret.connector
                        ? {
                            id: tool.auth.secret.connector,
                            name: tool.auth.secret.connector,
                          }
                        : null
                    }
                    onChange={(v) =>
                      v &&
                      patch({
                        auth: {
                          ...tool.auth!,
                          secret: { connector: String(v.id), field: '' },
                        },
                      })
                    }
                  />
                </div>
                <div className='w-48'>
                  <InputSelect
                    label={t`Field`}
                    rightSectionIcon='lucide:chevrons-up-down'
                    options={(connector?.fields ?? []).map((f) => ({
                      id: f,
                      name: f,
                    }))}
                    value={
                      tool.auth.secret.field
                        ? {
                            id: tool.auth.secret.field,
                            name: tool.auth.secret.field,
                          }
                        : null
                    }
                    onChange={(v) =>
                      v &&
                      patch({
                        auth: {
                          ...tool.auth!,
                          secret: { ...tool.auth!.secret, field: String(v.id) },
                        },
                      })
                    }
                  />
                </div>
                {tool.auth.type !== 'bearer' ? (
                  <div className='w-44'>
                    <InputText
                      value={tool.auth.name ?? ''}
                      label={
                        tool.auth.type === 'header'
                          ? t`Header name`
                          : t`Parameter name`
                      }
                      onChange={(name) =>
                        patch({ auth: { ...tool.auth!, name } })
                      }
                    />
                  </div>
                ) : null}
              </>
            ) : null}
          </div>
          {tool.auth && connectors.length === 0 ? (
            <p className='text-11 text-gray-9'>{t`No connector with a saved key was found. Save the key in the connector settings first, then come back.`}</p>
          ) : null}
        </section>

        <section className='space-y-2' data-testid='http-result'>
          <div className='text-13 font-medium text-gray-12'>{t`What it gives back`}</div>
          <p className='text-11 text-gray-9'>{t`The service must answer with JSON. Say where each value is in the answer, for example rates.EUR or items.0.id.`}</p>
          {tool.result.map((r, k) => (
            <div
              className='flex flex-wrap items-end gap-2 rounded-lg border border-gray-3 p-2'
              key={k}
            >
              <div className='w-40'>
                <InputText
                  label={t`Name`}
                  value={r.name}
                  onChange={(name) => setResult(k, { name })}
                />
              </div>
              <div className='w-32'>
                <InputSelect
                  label={t`Type`}
                  options={typeOptions}
                  rightSectionIcon='lucide:chevrons-up-down'
                  value={typeOptions.find((o) => o.id === r.type) ?? null}
                  onChange={(v) =>
                    v && setResult(k, { type: v.id as ValueType })
                  }
                />
              </div>
              <div className='min-w-40 flex-1'>
                <InputText
                  label={t`Path in the answer`}
                  value={r.path}
                  onChange={(path) => setResult(k, { path })}
                />
              </div>
              <div className='flex items-center gap-1.5 pb-1 text-11 text-gray-10'>
                <InputSwitch
                  checked={r.required !== false}
                  onChange={(c) => setResult(k, { required: c })}
                />
                {t`Required`}
              </div>
              <IconButton
                ariaLabel={t`Delete result`}
                disabled={tool.result.length <= 1}
                icon='lucide:trash-2'
                size='sm'
                onClick={() =>
                  patch({ result: tool.result.filter((_, j) => j !== k) })
                }
              />
            </div>
          ))}
          <Button
            disabled={tool.result.length >= HTTP_LIMITS.result}
            icon='lucide:plus'
            label={t`Add result`}
            size='sm'
            variant='outline'
            onClick={() =>
              patch({ result: [...tool.result, newResultField(tool)] })
            }
          />
        </section>

        <section className='flex flex-wrap items-end gap-2'>
          <div className='w-36'>
            <InputText
              description={t`Up to 25.`}
              label={t`Seconds to wait`}
              value={String(tool.timeout_s ?? 10)}
              onChange={(v) => patch({ timeout_s: Number(v) || undefined })}
            />
          </div>
          <div className='w-40'>
            <InputText
              description={t`Up to 1000 KB.`}
              label={t`Largest answer (KB)`}
              value={String(
                Math.round((tool.max_response_bytes ?? 100_000) / 1000),
              )}
              onChange={(v) =>
                patch({
                  max_response_bytes: Number(v) ? Number(v) * 1000 : undefined,
                })
              }
            />
          </div>
          <div className='w-36'>
            <InputText
              description={t`In one run, up to 20.`}
              label={t`Calls per run`}
              value={String(tool.max_calls ?? 5)}
              onChange={(v) => patch({ max_calls: Number(v) || undefined })}
            />
          </div>
        </section>

        <div className='flex items-center gap-2 text-12 text-gray-11'>
          <InputSwitch
            checked={tool.enabled !== false}
            onChange={(enabled) => patch({ enabled })}
          />
          {t`Switched on`}
        </div>
        <div className='flex items-center gap-2 text-12 text-gray-11'>
          <InputSwitch checked={required} onChange={setRequired} />
          {t`The agent must call this tool before it can finish`}
        </div>

        <AgentConnectorTester
          kind='http'
          liveEnabled={liveEnabled}
          tool={tool}
          onTest={(inputs, go) => onTest(current.tool, inputs, go)}
        />

        {showProblems && problems.length ? (
          <div className='space-y-0.5' data-testid='http-problems'>
            {problems.map((p) => (
              <p className='text-11 text-red-11' key={p}>
                {p}
              </p>
            ))}
          </div>
        ) : null}
        {issues.length ? (
          <div className='space-y-0.5' data-testid='http-issues'>
            {issues.map((i, k) => (
              <p className='text-11 text-red-11' key={k}>
                {i.path ? `${i.path}: ` : ''}
                {i.message}
              </p>
            ))}
          </div>
        ) : null}
        {message ? <p className='text-11 text-red-11'>{message}</p> : null}

        <div className='flex justify-end gap-2'>
          <Button
            color='gray'
            label={t`Cancel`}
            variant='ghost'
            onClick={onClose}
          />
          <Button
            data-testid='http-save'
            label={t`Save tool`}
            loading={busy}
            onClick={() => void save()}
          />
        </div>
      </div>
    </Modal>
  )
}
