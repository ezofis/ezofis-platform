import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import type { FormulaToolView } from '@/api/v6/agentTools'
import Badge from '@/components/base/Badge'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import ConfirmDialog from '@/components/base/ConfirmDialog'
import useAgentTools, {
  type ToolSaveOutcome,
} from '../../../hooks/useAgentTools'
import { toolSummary } from '../../../utils/agentToolsModel'
import AgentFormulaToolDialog from './AgentFormulaToolDialog'
import SettingCard from './SettingCard'
import SettingsSection from './SettingsSection'

interface Props {
  slug: string
}

/**
 * The agent's tools: the built-in ones, your own formula tools (create, edit, try, delete) and the kinds that are coming.
 * Formula tools belong to the agent (every workflow that uses it); saving makes a new version of the agent.
 */
export default function AgentToolsSection({ slug }: Props) {
  const { t } = useLingui()
  const [isOpen, setIsOpen] = useState(false)
  const ed = useAgentTools(slug, isOpen)
  const [editing, setEditing] = useState<'new' | FormulaToolView | null>(null)
  const [doomed, setDoomed] = useState<FormulaToolView | null>(null)
  const [note, setNote] = useState('')
  const data = ed.data
  const doomedName = doomed?.name ?? ''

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
              description={t`Small calculations you define. The agent calls them by name, and every call shows in the run.`}
              icon='lucide:function-square'
              iconClassName='text-green-10'
              title={t`Your tools`}
            >
              {data.formula.length === 0 ? (
                <p className='text-11 text-gray-9'>{t`No tools yet. Add one, for example a budget check that looks up a limit.`}</p>
              ) : null}
              {data.formula.map((f) => (
                <div
                  className='flex items-center gap-2 rounded-lg border border-gray-3 px-2.5 py-1.5'
                  data-testid={`agent-formula-${f.name}`}
                  key={f.name}
                >
                  <button
                    className='flex min-w-0 flex-1 flex-col items-start text-left'
                    type='button'
                    onClick={() => setEditing(f)}
                  >
                    <span className='flex items-center gap-1.5'>
                      <span className='truncate font-mono text-12 font-medium text-gray-12'>
                        {f.name}
                      </span>
                      {f.required ? (
                        <Badge color='blue' label={t`Required`} />
                      ) : null}
                      {f.enabled === false ? (
                        <Badge color='gray' label={t`Off`} />
                      ) : null}
                    </span>
                    <span className='line-clamp-2 text-11 text-gray-9'>
                      {f.description}
                    </span>
                    <span className='text-11 text-gray-9'>
                      {toolSummary(f)}
                    </span>
                  </button>
                  <IconButton
                    ariaLabel={t`Delete tool`}
                    icon='lucide:trash-2'
                    size='sm'
                    onClick={() => setDoomed(f)}
                  />
                </div>
              ))}
              <Button
                data-testid='agent-formula-add'
                icon='lucide:plus'
                label={t`Add tool`}
                size='sm'
                variant='outline'
                onClick={() => setEditing('new')}
              />
              {note ? (
                <p
                  className='text-11 text-green-11'
                  data-testid='agent-tools-saved'
                >
                  {note}
                </p>
              ) : null}
            </SettingCard>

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
              {data.other_kinds.map((o) => (
                <div
                  className='flex items-center gap-2'
                  data-testid={`agent-tool-kind-${o.kind}`}
                  key={o.kind}
                >
                  <span className='text-12 text-gray-12'>{o.label}</span>
                  <Badge color='gray' label={t`Coming soon`} />
                  <span className='line-clamp-1 flex-1 text-11 text-gray-9'>
                    {o.help}
                  </span>
                </div>
              ))}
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

            <ConfirmDialog
              confirmLabel={t`Delete`}
              description={t`Delete the tool ${doomedName}? The agent stops being able to call it, in every workflow that uses this agent, as soon as the new version is live.`}
              opened={Boolean(doomed)}
              title={t`Delete tool`}
              variant='danger'
              onCancel={() => setDoomed(null)}
              onConfirm={async () => {
                const name = doomed?.name
                setDoomed(null)
                if (name) finish(await ed.remove(name))
              }}
            />
          </>
        ) : null}
      </div>
    </SettingsSection>
  )
}
