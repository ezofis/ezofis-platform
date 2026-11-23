import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import type {
  AgentToolDef,
  ToolIssue,
  ToolsEditorHelp,
  ToolTestResult,
} from '@/api/v6/agentTools'
import Button from '@/components/base/button/Button'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputSwitch from '@/components/base/inputs/InputSwitch'
import InputText from '@/components/base/inputs/InputText'
import InputTextarea from '@/components/base/inputs/InputTextarea'
import Modal from '@/components/base/Modal'
import type { ToolSaveOutcome } from '../../../hooks/useAgentTools'
import {
  agentProblems,
  emptyAgentTool,
  linesOf,
  mapToText,
  textToMap,
} from '../../../utils/agentConnectorToolsModel'
import AgentConnectorTester from './AgentConnectorTester'
import AgentToolInputs from './AgentToolInputs'

interface Props {
  editor: ToolsEditorHelp
  opened: boolean
  /** The tool being edited; null creates a new one. */
  original: AgentToolDef | null
  required: boolean
  onClose: () => void
  onSave: (tool: AgentToolDef, required: boolean) => Promise<ToolSaveOutcome>
  onTest: (
    tool: AgentToolDef,
    inputs?: Record<string, unknown>,
    go?: boolean,
  ) => Promise<ToolTestResult>
}

/**
 * Create or edit an agent tool: another published agent of this account that the agent can ask. The other agent keeps its own instructions,
 * required tools and checks; its answer comes back as the tool's result and its token use counts in this agent's budget.
 */
export default function AgentAskToolDialog({
  editor,
  opened,
  original,
  required: requiredNow,
  onClose,
  onSave,
  onTest,
}: Props) {
  const { t } = useLingui()
  const [tool, setTool] = useState<AgentToolDef>(
    () => original ?? emptyAgentTool(),
  )
  const [mapping, setMapping] = useState(mapToText(original?.input_map))
  const [returns, setReturns] = useState(
    (original?.return_fields ?? []).join('\n'),
  )
  const [required, setRequired] = useState(requiredNow)
  const [busy, setBusy] = useState(false)
  const [issues, setIssues] = useState<ToolIssue[]>([])
  const [message, setMessage] = useState('')
  const [showProblems, setShowProblems] = useState(false)
  const patch = (p: Partial<AgentToolDef>) =>
    setTool((prev) => ({ ...prev, ...p }))
  const agents = editor.agents ?? []
  const built: AgentToolDef = {
    ...tool,
    input_map: textToMap(mapping),
    return_fields: linesOf(returns).length ? linesOf(returns) : null,
  }
  const problems = agentProblems(built)
  const chosen = agents.find((a) => a.slug === tool.agent)
  const depths = [1, 2, 3].map((n) => ({ id: String(n), name: String(n) }))

  const save = async () => {
    setShowProblems(true)
    setMessage('')
    setIssues([])
    if (problems.length) return
    setBusy(true)
    const out = await onSave(built, required)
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
      width={720}
      onClose={onClose}
    >
      <div
        className='max-h-[85vh] space-y-4 overflow-y-auto p-5'
        data-testid='ask-dialog'
      >
        <div>
          <div className='text-15 font-medium text-gray-12'>
            {original ? t`Edit agent tool` : t`New agent tool`}
          </div>
          <p className='text-12 text-gray-10'>{t`Lets this agent ask another agent of your account. The other agent must be published. It does its own checks, and its token use counts in this agent's budget.`}</p>
        </div>

        <InputText
          description={t`What the agent calls it: lowercase letters, digits and underscores, for example ask_approvals.`}
          label={t`Tool name`}
          value={tool.name}
          onChange={(name) => patch({ name })}
        />
        <InputSelect
          description={t`Only published agents can be asked.`}
          label={t`Agent to ask`}
          rightSectionIcon='lucide:chevrons-up-down'
          options={agents.map((a) => ({
            id: a.slug,
            name: a.published ? a.name : `${a.name} (${t`not published`})`,
          }))}
          value={
            tool.agent
              ? { id: tool.agent, name: chosen?.name ?? tool.agent }
              : null
          }
          onChange={(v) =>
            v &&
            patch({
              agent: String(v.id),
              label: tool.label || agents.find((a) => a.slug === v.id)?.name,
            })
          }
        />
        <InputText
          description={t`How the run record names it: "Asked the ... agent".`}
          label={t`Plain name`}
          value={tool.label ?? ''}
          onChange={(label) => patch({ label })}
        />
        <InputTextarea
          description={t`The agent reads this to decide when to ask. Say what it takes and what the answer is.`}
          label={t`When to ask`}
          minRows={2}
          value={tool.description}
          onChange={(description) => patch({ description })}
        />

        <AgentToolInputs
          inputs={tool.inputs}
          onChange={(inputs) => patch({ inputs })}
        />

        <InputTextarea
          description={t`Optional. One per line as field = {{value}}, to say which field of the other agent each value goes to. Empty: the same names.`}
          label={t`Where the values go`}
          minRows={2}
          value={mapping}
          onChange={setMapping}
        />
        <InputTextarea
          description={t`Optional. One field name per line. Empty: the agent gets the whole answer.`}
          label={t`Fields to give back`}
          minRows={2}
          value={returns}
          onChange={setReturns}
        />

        <section className='flex flex-wrap items-end gap-2'>
          <div className='w-44'>
            <InputSelect
              description={t`How many agents may ask agents in a row.`}
              label={t`Levels allowed`}
              options={depths}
              rightSectionIcon='lucide:chevrons-up-down'
              value={
                depths.find((d) => d.id === String(tool.max_depth ?? 2)) ?? null
              }
              onChange={(v) => v && patch({ max_depth: Number(v.id) })}
            />
          </div>
          <div className='w-36'>
            <InputText
              description={t`In one run, up to 10.`}
              label={t`Calls per run`}
              value={String(tool.max_calls ?? 3)}
              onChange={(v) => patch({ max_calls: Number(v) || undefined })}
            />
          </div>
        </section>
        <div className='flex items-center gap-2 text-12 text-gray-11'>
          <InputSwitch
            checked={tool.pass_documents === true}
            onChange={(pass_documents) => patch({ pass_documents })}
          />
          {t`Give the other agent the documents of this run`}
        </div>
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
          kind='agent'
          tool={tool}
          onTest={(inputs, go) => onTest(built, inputs, go)}
        />

        {showProblems && problems.length ? (
          <div className='space-y-0.5' data-testid='ask-problems'>
            {problems.map((p) => (
              <p className='text-11 text-red-11' key={p}>
                {p}
              </p>
            ))}
          </div>
        ) : null}
        {issues.length ? (
          <div className='space-y-0.5' data-testid='ask-issues'>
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
            data-testid='ask-save'
            label={t`Save tool`}
            loading={busy}
            onClick={() => void save()}
          />
        </div>
      </div>
    </Modal>
  )
}
