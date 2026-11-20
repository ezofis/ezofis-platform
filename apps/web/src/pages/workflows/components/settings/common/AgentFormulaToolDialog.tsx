import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import type {
  FormulaInput,
  FormulaOutput,
  FormulaTool,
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
  emptyTool,
  LIMITS,
  namesAt,
  newInput,
  newOutput,
  toolProblems,
  TYPE_LABELS,
} from '../../../utils/agentToolsModel'
import AgentFormulaExpr from './AgentFormulaExpr'
import AgentFormulaSteps from './AgentFormulaSteps'
import AgentFormulaTester from './AgentFormulaTester'

interface Props {
  editor: ToolsEditorHelp
  opened: boolean
  /** The tool being edited; null creates a new one. */
  original: FormulaTool | null
  required: boolean
  onClose: () => void
  onSave: (tool: FormulaTool, required: boolean) => Promise<ToolSaveOutcome>
  onTest: (
    tool: FormulaTool,
    inputs?: Record<string, unknown>,
  ) => Promise<ToolTestResult>
}

/**
 * Create or edit a formula tool: name, what it does, the values it takes, the steps and the answer it gives, with a tester.
 * A formula tool is a calculation, a table lookup or a rule table: it cannot read files, call the network or run code.
 */
export default function AgentFormulaToolDialog({
  editor,
  opened,
  original,
  required: requiredNow,
  onClose,
  onSave,
  onTest,
}: Props) {
  const { t } = useLingui()
  const [tool, setTool] = useState<FormulaTool>(() => original ?? emptyTool())
  const [required, setRequired] = useState(requiredNow)
  const [busy, setBusy] = useState(false)
  const [issues, setIssues] = useState<ToolIssue[]>([])
  const [message, setMessage] = useState('')
  const [showProblems, setShowProblems] = useState(false)
  const problems = toolProblems(tool)
  const typeOptions = editor.value_types.map((v) => ({
    id: v,
    name: TYPE_LABELS[v as ValueType] ?? v,
  }))
  const typeOf = (v: ValueType) => typeOptions.find((o) => o.id === v) ?? null
  const patch = (p: Partial<FormulaTool>) =>
    setTool((prev) => ({ ...prev, ...p }))
  const setInput = (i: number, p: Partial<FormulaInput>) =>
    patch({ inputs: tool.inputs.map((x, j) => (j === i ? { ...x, ...p } : x)) })
  const setOut = (i: number, p: Partial<FormulaOutput>) =>
    patch({ result: tool.result.map((x, j) => (j === i ? { ...x, ...p } : x)) })

  const save = async () => {
    setShowProblems(true)
    setMessage('')
    setIssues([])
    if (problems.length) return
    setBusy(true)
    const out = await onSave(tool, required)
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
        data-testid='formula-dialog'
      >
        <div>
          <div className='text-15 font-medium text-gray-12'>
            {original ? t`Edit tool` : t`New tool`}
          </div>
          <p className='text-12 text-gray-10'>{t`A tool is a small calculation the agent can call. It is built from a calculation, a table lookup or a rule table. It cannot read files, call the network or run code.`}</p>
        </div>

        <InputText
          description={t`What the agent calls it: lowercase letters, digits and underscores, for example budget_check.`}
          label={t`Tool name`}
          value={tool.name}
          onChange={(name) => patch({ name })}
        />
        <InputTextarea
          description={t`The agent reads this to decide when to use the tool. Say what it takes and what it gives.`}
          label={t`What it does`}
          minRows={2}
          value={tool.description}
          onChange={(description) => patch({ description })}
        />

        <section className='space-y-2' data-testid='formula-inputs'>
          <div className='text-13 font-medium text-gray-12'>{t`What it takes`}</div>
          {tool.inputs.map((i, k) => (
            <div
              className='flex flex-wrap items-end gap-2 rounded-lg border border-gray-3 p-2'
              key={k}
            >
              <div className='w-36'>
                <InputText
                  label={t`Name`}
                  value={i.name}
                  onChange={(name) => setInput(k, { name })}
                />
              </div>
              <div className='w-36'>
                <InputSelect
                  label={t`Type`}
                  options={typeOptions}
                  rightSectionIcon='lucide:chevrons-up-down'
                  value={typeOf(i.type)}
                  onChange={(v) =>
                    v && setInput(k, { type: v.id as ValueType })
                  }
                />
              </div>
              <div className='min-w-40 flex-1'>
                <InputText
                  label={t`Description`}
                  value={i.description ?? ''}
                  onChange={(description) => setInput(k, { description })}
                />
              </div>
              <div className='flex items-center gap-1.5 pb-1 text-11 text-gray-10'>
                <InputSwitch
                  checked={i.required !== false}
                  onChange={(c) =>
                    setInput(k, {
                      default: c ? undefined : i.default,
                      required: c,
                    })
                  }
                />
                {t`Required`}
              </div>
              {i.required === false ? (
                <div className='w-28'>
                  <InputText
                    label={t`Default`}
                    value={i.default === undefined ? '' : String(i.default)}
                    onChange={(d) => setInput(k, { default: d })}
                  />
                </div>
              ) : null}
              <IconButton
                ariaLabel={t`Delete input`}
                icon='lucide:trash-2'
                size='sm'
                onClick={() =>
                  patch({ inputs: tool.inputs.filter((_, j) => j !== k) })
                }
              />
            </div>
          ))}
          <Button
            disabled={tool.inputs.length >= LIMITS.inputs}
            icon='lucide:plus'
            label={t`Add input`}
            size='sm'
            variant='outline'
            onClick={() => patch({ inputs: [...tool.inputs, newInput(tool)] })}
          />
        </section>

        <section className='space-y-2'>
          <div className='text-13 font-medium text-gray-12'>{t`Steps`}</div>
          <AgentFormulaSteps
            tables={editor.tables}
            tool={tool}
            onChange={(steps) => patch({ steps })}
          />
        </section>

        <section className='space-y-2' data-testid='formula-result'>
          <div className='text-13 font-medium text-gray-12'>{t`What it gives back`}</div>
          {tool.result.map((r, k) => (
            <div
              className='space-y-2 rounded-lg border border-gray-3 p-2'
              key={k}
            >
              <div className='flex items-end gap-2'>
                <div className='w-44'>
                  <InputText
                    label={t`Name`}
                    value={r.name}
                    onChange={(name) => setOut(k, { name })}
                  />
                </div>
                <div className='w-40'>
                  <InputSelect
                    label={t`Type`}
                    options={typeOptions}
                    rightSectionIcon='lucide:chevrons-up-down'
                    value={typeOf(r.type)}
                    onChange={(v) =>
                      v && setOut(k, { type: v.id as ValueType })
                    }
                  />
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
              <AgentFormulaExpr
                description={t`How to work it out, for example: within ? "ok" : "over".`}
                label={t`Value`}
                names={namesAt(tool, tool.steps.length)}
                testId={`formula-result-${k}-expr`}
                value={r.expr}
                onChange={(expr) => setOut(k, { expr })}
              />
            </div>
          ))}
          <Button
            disabled={tool.result.length >= LIMITS.result}
            icon='lucide:plus'
            label={t`Add result`}
            size='sm'
            variant='outline'
            onClick={() => patch({ result: [...tool.result, newOutput(tool)] })}
          />
        </section>

        <details className='rounded-lg border border-gray-3 p-2.5'>
          <summary className='cursor-pointer text-12 font-medium text-gray-12'>{t`What can I write in a formula?`}</summary>
          <ul className='mt-2 space-y-1 text-11 text-gray-10'>
            {editor.functions.map((f) => (
              <li key={f.name}>
                <span className='font-mono text-gray-12'>{f.example}</span> -{' '}
                {f.help}
              </li>
            ))}
            <li>{t`Numbers: a number is a decimal. Write 1000 or 1000.0 to compare with a number; do not mix whole-number functions with decimals in one comparison.`}</li>
          </ul>
        </details>

        <div className='flex items-center gap-2 text-12 text-gray-11'>
          <InputSwitch checked={required} onChange={setRequired} />
          {t`The agent must call this tool before it can finish`}
        </div>

        <AgentFormulaTester tool={tool} onTest={onTest} />

        {showProblems && problems.length ? (
          <div className='space-y-0.5' data-testid='formula-problems'>
            {problems.map((p) => (
              <p className='text-11 text-red-11' key={p}>
                {p}
              </p>
            ))}
          </div>
        ) : null}
        {issues.length ? (
          <div className='space-y-0.5' data-testid='formula-issues'>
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
            data-testid='formula-save'
            label={t`Save tool`}
            loading={busy}
            onClick={() => void save()}
          />
        </div>
      </div>
    </Modal>
  )
}
