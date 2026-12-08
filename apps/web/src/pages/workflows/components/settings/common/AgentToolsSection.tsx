import { useLingui } from '@lingui/react/macro'
import { useContext, useState } from 'react'
import type {
  AgentToolView,
  ConnectorKind,
  FormulaToolView,
  HttpToolView,
} from '@/api/v6/agentTools'
import Badge from '@/components/base/Badge'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import ConfirmDialog from '@/components/base/ConfirmDialog'
import InputSwitch from '@/components/base/inputs/InputSwitch'
import SettingSwitchRow from '@/components/base/inputs/SettingSwitchRow'
import { openSettingsPage } from '@/pages/settings/helpers/settingsNavigation'
import useAgentTools, {
  type ToolSaveOutcome,
} from '../../../hooks/useAgentTools'
import {
  agentSummary,
  httpSummary,
} from '../../../utils/agentConnectorToolsModel'
import { toolSummary } from '../../../utils/agentToolsModel'
import AgentAskToolDialog from './AgentAskToolDialog'
import AgentFormulaToolDialog from './AgentFormulaToolDialog'
import AgentHttpToolDialog from './AgentHttpToolDialog'
import SettingCard from './SettingCard'
import SettingsSection, { SectionsOpenByDefault } from './SettingsSection'

interface Props {
  slug: string
}

interface RowProps {
  description: string
  enabled: boolean
  kindLabel: string
  name: string
  required: boolean
  summary: string
  testId: string
  onDelete: () => void
  onOpen: () => void
  onToggle: (on: boolean) => Promise<void>
}

/**
 * The agent's tools: the built-in ones, your own formula tools (create, edit, try, delete) and the kinds that are coming.
 * Formula tools belong to the agent (every workflow that uses it); saving makes a new version of the agent.
 */
export default function AgentToolsSection({ slug }: Props) {
  const { t } = useLingui()
  // On the Agents tabs the section is shown open from the start, so it must
  // also load from the start (the tools are only fetched while it is open).
  const [isOpen, setIsOpen] = useState(useContext(SectionsOpenByDefault))
  const ed = useAgentTools(slug, isOpen)
  const [editing, setEditing] = useState<'new' | FormulaToolView | null>(null)
  const [editingHttp, setEditingHttp] = useState<'new' | HttpToolView | null>(
    null,
  )
  const [editingAgent, setEditingAgent] = useState<
    'new' | AgentToolView | null
  >(null)
  const [doomed, setDoomed] = useState<FormulaToolView | null>(null)
  const [doomedOther, setDoomedOther] = useState<null | {
    kind: ConnectorKind
    name: string
  }>(null)
  const [note, setNote] = useState('')
  const data = ed.data
  const doomedName = doomed?.name ?? doomedOther?.name ?? ''
  const agentNames = Object.fromEntries(
    (data?.editor.agents ?? []).map((a) => [a.slug, a.name]),
  )
  // The kinds without their own editor yet (MCP): shown with what to do, not as a "coming soon" label.
  const otherKinds = (data?.other_kinds ?? []).filter(
    (o) => o.status === 'coming_soon',
  )
  const liveEnabled = data?.settings?.live_test_enabled ?? false
  const toolCount = data
    ? data.formula.length + (data.http ?? []).length + (data.agent ?? []).length
    : 0
  const toolsStatus = !data
    ? undefined
    : toolCount === 0
      ? t`None yet`
      : toolCount === 1
        ? t`1 tool`
        : t`${toolCount} tools`

  const setSwitch = async (body: {
    allow_insecure_http?: boolean
    live_test_enabled?: boolean
  }) => {
    const ok = await ed.saveSettings(body)
    setNote(ok ? t`Saved.` : t`Only an administrator can change this setting.`)
  }

  const finish = (out: ToolSaveOutcome) => {
    if (out.kind !== 'saved') return
    setNote(
      out.result.outcome === 'published'
        ? t`Saved. The new version is live.`
        : out.result.outcome === 'draft'
          ? t`Saved as a draft. It waits for the evaluation.`
          : t`Nothing changed.`,
    )
  }

  return (
    <SettingsSection
      icon='lucide:wrench'
      isOpen={isOpen}
      title={t`Tools`}
      variant='premium'
      onToggle={() => setIsOpen(!isOpen)}
    >
      <div
        className='flex flex-col gap-2.5 py-1'
        data-testid='agent-tools-section'
      >
        {ed.isLoading ? (
          <p className='text-11 text-gray-9'>{t`Loading the tools...`}</p>
        ) : null}
        {ed.isError ? (
          <p className='text-11 text-gray-9'>{t`Editing the tools is not available yet.`}</p>
        ) : null}
        {data ? (
          <>
            <SettingCard
              description={t`Actions the agent can take, like looking up live data. The agent calls them by name, and every call shows in the run.`}
              icon='lucide:function-square'
              iconClassName='text-green-10'
              status={toolsStatus}
              title={t`Your tools`}
            >
              {data.formula.length +
                (data.http ?? []).length +
                (data.agent ?? []).length ===
              0 ? (
                <p className='text-11 text-gray-9'>{t`No tools yet. Add one, for example a budget check that looks up a limit.`}</p>
              ) : null}
              {data.formula.map((f) => (
                <ToolRow
                  description={f.description}
                  enabled={f.enabled !== false}
                  key={`formula-${f.name}`}
                  kindLabel={t`Calculation`}
                  name={f.name}
                  required={f.required}
                  summary={toolSummary(f)}
                  testId={`agent-formula-${f.name}`}
                  onDelete={() => setDoomed(f)}
                  onOpen={() => setEditing(f)}
                  onToggle={async (on) =>
                    finish(
                      await ed.save(f.name, { ...f, enabled: on }, f.required),
                    )
                  }
                />
              ))}
              {(data.http ?? []).map((h) => (
                <ToolRow
                  description={h.description}
                  enabled={h.enabled !== false}
                  key={`http-${h.name}`}
                  kindLabel={t`HTTP call`}
                  name={h.name}
                  required={h.required}
                  summary={httpSummary(h)}
                  testId={`agent-http-${h.name}`}
                  onDelete={() =>
                    setDoomedOther({ kind: 'http', name: h.name })
                  }
                  onOpen={() => setEditingHttp(h)}
                  onToggle={async (on) =>
                    finish(
                      await ed.saveConnector(
                        'http',
                        h.name,
                        { ...h, enabled: on },
                        h.required,
                      ),
                    )
                  }
                />
              ))}
              {(data.agent ?? []).map((a) => (
                <ToolRow
                  description={a.description}
                  enabled={a.enabled !== false}
                  key={`agent-${a.name}`}
                  kindLabel={t`Agent`}
                  name={a.name}
                  required={a.required}
                  summary={agentSummary(a, agentNames[a.agent])}
                  testId={`agent-agent-${a.name}`}
                  onDelete={() =>
                    setDoomedOther({ kind: 'agent', name: a.name })
                  }
                  onOpen={() => setEditingAgent(a)}
                  onToggle={async (on) =>
                    finish(
                      await ed.saveConnector(
                        'agent',
                        a.name,
                        { ...a, enabled: on },
                        a.required,
                      ),
                    )
                  }
                />
              ))}
              <div className='flex flex-wrap gap-2'>
                <Button
                  data-testid='agent-formula-add'
                  icon='lucide:plus'
                  label={t`Add a calculation`}
                  size='sm'
                  variant='outline'
                  onClick={() => setEditing('new')}
                />
                {data.http ? (
                  <Button
                    data-testid='agent-http-add'
                    icon='lucide:globe'
                    label={t`Add an HTTP call`}
                    size='sm'
                    variant='outline'
                    onClick={() => setEditingHttp('new')}
                  />
                ) : null}
                {data.agent ? (
                  <Button
                    data-testid='agent-agent-add'
                    icon='lucide:bot'
                    label={t`Use another agent`}
                    size='sm'
                    variant='outline'
                    onClick={() => setEditingAgent('new')}
                  />
                ) : null}
              </div>
              {note ? (
                <p
                  className='text-11 text-green-11'
                  data-testid='agent-tools-saved'
                >
                  {note}
                </p>
              ) : null}
            </SettingCard>

            {data.settings ? (
              <SettingCard
                description={t`Rules for HTTP call tools in this account. They apply to every agent.`}
                icon='lucide:shield-check'
                iconClassName='text-blue-10'
                title={t`HTTP call settings`}
              >
                <SettingSwitchRow
                  checked={data.settings.live_test_enabled}
                  help={t`When on, the Test button can call the real service once. When off, you can only look at the request.`}
                  title={t`Let the Test button call the real service`}
                  onChange={(v) => void setSwitch({ live_test_enabled: v })}
                />
                <SettingSwitchRow
                  checked={data.settings.allow_insecure_http}
                  help={t`Normally only https addresses are allowed. Internal and private addresses are never allowed.`}
                  title={t`Allow plain http addresses`}
                  onChange={(v) => void setSwitch({ allow_insecure_http: v })}
                />
              </SettingCard>
            ) : null}

            <SettingCard
              description={t`Written and maintained by EZOFIS. They use the tables and rules of this agent.`}
              icon='lucide:blocks'
              iconClassName='text-purple-10'
              title={t`Built-in tools`}
            >
              {data.builtin.map((b) => (
                <div
                  className='flex items-start gap-2'
                  data-testid={`agent-builtin-${b.name}`}
                  key={b.name}
                >
                  <span className='font-mono text-12 text-gray-12'>
                    {b.name}
                  </span>
                  {b.required ? (
                    <Badge color='blue' label={t`Required`} />
                  ) : null}
                  <span className='line-clamp-1 flex-1 text-11 text-gray-9'>
                    {b.description}
                  </span>
                </div>
              ))}
            </SettingCard>

            <SettingCard
              icon='lucide:plug'
              iconClassName='text-gray-9'
              title={t`Connect other tools`}
            >
              {otherKinds.map((o) =>
                o.kind === 'mcp' ? (
                  <div
                    className='flex flex-wrap items-center justify-between gap-3'
                    data-testid='agent-tool-kind-mcp'
                    key={o.kind}
                  >
                    <div className='min-w-0 space-y-0.5'>
                      <span className='text-12 font-medium text-gray-12'>
                        {o.label}
                      </span>
                      <p className='text-11 text-gray-9'>
                        {t`Use tools offered by an MCP server. MCP connections and keys are set up in Settings, under MCP (coding assistants).`}
                      </p>
                    </div>
                    <Button
                      color='gray'
                      icon='lucide:settings'
                      label={t`Open MCP settings`}
                      size='sm'
                      variant='outline'
                      onClick={() => openSettingsPage('mcp')}
                    />
                  </div>
                ) : (
                  <div
                    className='flex items-center gap-2'
                    data-testid={`agent-tool-kind-${o.kind}`}
                    key={o.kind}
                  >
                    <span className='text-12 text-gray-12'>{o.label}</span>
                    <span className='line-clamp-1 flex-1 text-11 text-gray-9'>
                      {o.help}
                    </span>
                  </div>
                ),
              )}
            </SettingCard>

            {editing ? (
              <AgentFormulaToolDialog
                editor={data.editor}
                key={editing === 'new' ? 'new' : editing.name}
                original={editing === 'new' ? null : editing}
                required={editing === 'new' ? false : editing.required}
                opened
                onClose={() => setEditing(null)}
                onSave={async (tool, required) => {
                  const out = await ed.save(
                    editing === 'new' ? tool.name : editing.name,
                    tool,
                    required,
                  )
                  finish(out)
                  return out
                }}
                onTest={ed.test}
              />
            ) : null}

            {editingHttp ? (
              <AgentHttpToolDialog
                editor={data.editor}
                key={editingHttp === 'new' ? 'new-http' : editingHttp.name}
                liveEnabled={liveEnabled}
                original={editingHttp === 'new' ? null : editingHttp}
                required={editingHttp === 'new' ? false : editingHttp.required}
                opened
                onClose={() => setEditingHttp(null)}
                onSave={async (tool, required) => {
                  const out = await ed.saveConnector(
                    'http',
                    editingHttp === 'new' ? tool.name : editingHttp.name,
                    tool,
                    required,
                  )
                  finish(out)
                  return out
                }}
                onTest={(tool, inputs, go) =>
                  ed.testConnector('http', tool, inputs, go)
                }
              />
            ) : null}

            {editingAgent ? (
              <AgentAskToolDialog
                editor={data.editor}
                key={editingAgent === 'new' ? 'new-agent' : editingAgent.name}
                original={editingAgent === 'new' ? null : editingAgent}
                opened
                required={
                  editingAgent === 'new' ? false : editingAgent.required
                }
                onClose={() => setEditingAgent(null)}
                onSave={async (tool, required) => {
                  const out = await ed.saveConnector(
                    'agent',
                    editingAgent === 'new' ? tool.name : editingAgent.name,
                    tool,
                    required,
                  )
                  finish(out)
                  return out
                }}
                onTest={(tool, inputs, go) =>
                  ed.testConnector('agent', tool, inputs, go)
                }
              />
            ) : null}

            <ConfirmDialog
              confirmLabel={t`Delete`}
              description={t`Delete the tool ${doomedName}? The agent stops being able to call it, in every workflow that uses this agent, as soon as the new version is live.`}
              opened={Boolean(doomed) || Boolean(doomedOther)}
              title={t`Delete tool`}
              variant='danger'
              onCancel={() => {
                setDoomed(null)
                setDoomedOther(null)
              }}
              onConfirm={async () => {
                const name = doomed?.name
                const other = doomedOther
                setDoomed(null)
                setDoomedOther(null)
                if (other)
                  finish(await ed.removeConnector(other.kind, other.name))
                else if (name) finish(await ed.remove(name))
              }}
            />
          </>
        ) : null}
      </div>
    </SettingsSection>
  )
}

/** One tool of the agent, whatever its kind: kind badge, name, what it does, switched on or off, edit by clicking, delete. */
function ToolRow({
  description,
  enabled,
  kindLabel,
  name,
  required,
  summary,
  testId,
  onDelete,
  onOpen,
  onToggle,
}: RowProps) {
  const { t } = useLingui()
  return (
    <div
      className='flex items-center gap-2 rounded-lg border border-gray-3 px-2.5 py-1.5'
      data-testid={testId}
    >
      <button
        className='flex min-w-0 flex-1 flex-col items-start text-left'
        type='button'
        onClick={onOpen}
      >
        <span className='flex items-center gap-1.5'>
          <span className='truncate font-mono text-12 font-medium text-gray-12'>
            {name}
          </span>
          <Badge color='purple' label={kindLabel} />
          {required ? <Badge color='blue' label={t`Required`} /> : null}
          {enabled ? null : <Badge color='gray' label={t`Off`} />}
        </span>
        <span className='line-clamp-2 text-11 text-gray-9'>{description}</span>
        <span className='text-11 text-gray-9'>{summary}</span>
      </button>
      <InputSwitch
        aria-label={t`Switch ${name} on or off`}
        checked={enabled}
        onChange={(on) => void onToggle(on)}
      />
      <IconButton
        ariaLabel={t`Delete tool`}
        icon='lucide:trash-2'
        size='sm'
        onClick={onDelete}
      />
    </div>
  )
}
