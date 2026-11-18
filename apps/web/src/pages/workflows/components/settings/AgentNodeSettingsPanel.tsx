import type { Node } from '@xyflow/react'
import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { requestApi } from '@/api/requests/requests'
import { agentDraftApi } from '@/api/v6/agentDraft'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import InputNumber from '@/components/base/inputs/InputNumber'
import InputSegmentedControl from '@/components/base/inputs/InputSegmentedControl'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputSwitch from '@/components/base/inputs/InputSwitch'
import { usePublishedAgents } from '../../hooks/useAgentBuilder'
import useAgentDraftEditor from '../../hooks/useAgentDraftEditor'
import useWorkflowStore from '../../stores/useWorkflowStore'
import { extractFormControls, validateAgentNode } from '../../utils/agentNode'
import useAgentNode from '../agent/useAgentNode'
import AgentChecksSection from './common/AgentChecksSection'
import AgentInputsMappingSection from './common/AgentInputsMappingSection'
import AgentInstructionSection from './common/AgentInstructionSection'
import AgentKnowledgeEditor from './common/AgentKnowledgeEditor'
import { type LoadStatus } from './common/AgentReadOnlySections'
import AgentSaveBar from './common/AgentSaveBar'
import AgentSkillsSection from './common/AgentSkillsSection'
import AgentTablesEditor from './common/AgentTablesEditor'
import AgentTestRun from './common/AgentTestRun'
import AgentVersionsPanel from './common/AgentVersionsPanel'
import ConnectionsRouting from './common/ConnectionsRouting'
import SettingsSection from './common/SettingsSection'

export default function AgentNodeSettingsPanel({ node }: { node: Node }) {
  const { t } = useLingui()
  const ctx = useAgentNode(node)
  const { agent, outgoing, summary, update, versions } = ctx
  const agents = usePublishedAgents()
  const workflowFormId = useWorkflowStore((s) => s.form)
  const formId = agent.form?.formId || String(workflowFormId || '')
  const formQuery = useQuery({
    enabled: Boolean(agent.form && formId),
    queryKey: ['agent-node-form-controls', formId],
    staleTime: 60_000,
    queryFn: async () =>
      extractFormControls((await requestApi.getForm(formId))?.formJson),
  })
  const [open, setOpen] = useState({ basic: true, scoring: false })
  const editor = useAgentDraftEditor(agent.agentSlug)
  const { content, server } = editor
  const editReason = !agent.agentSlug
    ? t`Choose an agent under Basic Setup first.`
    : editor.isLoading
      ? t`Loading the agent...`
      : editor.isError || !content
        ? t`The agent could not be loaded, so nothing can be edited here.`
        : undefined
  const loadStatus: LoadStatus = editor.isLoading
    ? 'loading'
    : editor.isError
      ? 'error'
      : 'ready'

  const issues = validateAgentNode(agent, {
    controls: agent.form ? formQuery.data : undefined,
    ruleIds: outgoing.map((e) => e.id),
    summary,
  })
  const errors = issues.filter((i) => i.severity === 'error')

  const agentOptions = (agents.data || []).map((a) => ({
    description: a.description,
    id: a.slug,
    name: a.name,
  }))
  const published = versions.filter((v) => v.state === 'published')
  const latest = published.reduce((m, v) => Math.max(m, v.number), 0)
  const newerExists =
    agent.versionPolicy === 'pinned' &&
    Boolean(agent.pinnedVersion) &&
    latest > (agent.pinnedVersion || 0)
  const numberOptions = published.map((v) => ({
    id: String(v.number),
    name: `v${v.number}`,
  }))
  const scalarProps = (summary?.properties || []).filter(
    (p) => p.kind === 'number',
  )

  const chooseAgent = (slug: string) => {
    const picked = (agents.data || []).find((a) => a.slug === slug)
    update((prev) =>
      prev.agentSlug === slug
        ? prev
        : {
            ...prev,
            agentSlug: slug,
            display: {
              ...prev.display,
              tabTitle: picked?.tabTitle || prev.display?.tabTitle,
            },
            outcomes: {},
            pinnedVersion: undefined,
          },
    )
  }

  return (
    <div className='h-full overflow-y-auto p-4' data-testid='agent-node-panel'>
      <div className='flex flex-col gap-1'>
        {agent.agentSlug && editor.isError ? (
          <div
            className='mb-2 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-red-6 bg-red-2 p-3 text-12 text-red-11'
            data-testid='agent-load-error'
            role='alert'
          >
            <span>
              {t`Could not load this agent's instruction, skills, rules, documents and tables. They are not empty, they just could not be read.`}
            </span>
            <Button
              color='red'
              label={t`Try again`}
              size='sm'
              variant='outline'
              onClick={editor.retry}
            />
          </div>
        ) : null}
        {errors.length > 0 ? (
          <div
            className='mb-2 rounded-xl border border-red-6 bg-red-2 p-3 text-12 text-red-11'
            data-testid='agent-issues'
            role='alert'
          >
            <div className='mb-1 flex items-center gap-1.5 font-medium'>
              <Icon className='size-4' name='lucide:triangle-alert' />
              {t`Needs attention`}
            </div>
            <ul className='list-disc space-y-0.5 pl-5'>
              {errors.map((i, n) => (
                <li key={`${i.path}-${n}`}>{i.message}</li>
              ))}
            </ul>
          </div>
        ) : null}

        <SettingsSection
          icon='lucide:bot'
          isOpen={open.basic}
          title={t`Basic Setup`}
          onToggle={() => setOpen((o) => ({ ...o, basic: !o.basic }))}
        >
          <div className='space-y-3'>
            <div className='space-y-1.5'>
              <div className='text-12 font-medium text-gray-12'>{t`Agent`}</div>
              <InputSelect
                options={agentOptions}
                rightSectionIcon='lucide:chevrons-up-down'
                searchable
                placeholder={
                  agents.isLoading
                    ? t`Loading agents...`
                    : t`Select an agent...`
                }
                value={
                  agent.agentSlug
                    ? (agentOptions.find((o) => o.id === agent.agentSlug) ?? {
                        id: agent.agentSlug,
                        name: agent.agentSlug,
                      })
                    : null
                }
                onChange={(val) => val && chooseAgent(String(val.id))}
              />
              {agents.isError ? (
                <p className='text-11 text-red-10'>
                  {t`Could not load the published agents.`}
                </p>
              ) : null}
            </div>

            <div className='space-y-1.5'>
              <div className='text-12 font-medium text-gray-12'>{t`Version`}</div>
              <InputSegmentedControl
                options={[
                  { id: 'latest', name: t`Latest published` },
                  { id: 'pinned', name: t`Pinned` },
                ]}
                value={{
                  id: agent.versionPolicy,
                  name: agent.versionPolicy,
                }}
                onChange={(opt) =>
                  update((prev) => ({
                    ...prev,
                    pinnedVersion:
                      opt.id === 'pinned'
                        ? (prev.pinnedVersion ?? (latest || undefined))
                        : undefined,
                    versionPolicy: opt.id as 'latest' | 'pinned',
                  }))
                }
              />
              {agent.versionPolicy === 'pinned' ? (
                <InputSelect
                  options={numberOptions}
                  placeholder={t`Select version...`}
                  rightSectionIcon='lucide:chevrons-up-down'
                  value={
                    agent.pinnedVersion
                      ? {
                          id: String(agent.pinnedVersion),
                          name: `v${agent.pinnedVersion}`,
                        }
                      : null
                  }
                  onChange={(val) =>
                    update((prev) => ({
                      ...prev,
                      pinnedVersion: val ? Number(val.id) : undefined,
                    }))
                  }
                />
              ) : null}
              {newerExists ? (
                <div
                  className='flex items-center justify-between gap-2 rounded-lg bg-orange-2 px-3 py-2 text-12 text-orange-11'
                  data-testid='agent-newer-version'
                >
                  <span>{t`A newer version (v${latest}) is published.`}</span>
                  <button
                    className='font-medium underline'
                    type='button'
                    onClick={() =>
                      update((prev) => ({ ...prev, pinnedVersion: latest }))
                    }
                  >
                    {t`Use v${latest}`}
                  </button>
                </div>
              ) : null}
            </div>

            <div className='grid grid-cols-2 items-end gap-3'>
              <InputNumber
                allowDecimal={false}
                description={t`Whole run, 10 to 3600 seconds.`}
                label={t`Timeout (seconds)`}
                max={3600}
                min={10}
                value={agent.timeoutSec ?? 300}
                onChange={(v) =>
                  update((prev) => ({
                    ...prev,
                    timeoutSec: v === '' ? undefined : Number(v),
                  }))
                }
              />
              <div className='flex items-center justify-between gap-2 pb-1'>
                <span className='text-12 text-gray-11'>{t`Start automatically`}</span>
                <InputSwitch
                  checked={agent.runMode !== 'on_request'}
                  onChange={(checked) =>
                    update((prev) => ({
                      ...prev,
                      runMode: checked ? 'auto' : 'on_request',
                    }))
                  }
                />
              </div>
            </div>

            <Button color='gray' size='sm' variant='outline' disabled>
              {t`Open agent in builder`}
            </Button>
          </div>
        </SettingsSection>

        <AgentInstructionSection
          disabledReason={editReason}
          failed={editor.isError}
          instructions={content?.instructions ?? ''}
          note={agent.inputs?.nodeNote || ''}
          onInstructions={(value) =>
            editor.edit((prev) => ({ ...prev, instructions: value }))
          }
          onNote={(value) =>
            update((prev) => ({
              ...prev,
              inputs: { ...prev.inputs, nodeNote: value },
            }))
          }
        />

        <AgentSkillsSection
          disabledReason={editReason}
          failed={editor.isError}
          rules={content?.rules ?? []}
          skills={content?.skills ?? []}
          onRules={(rules) => editor.edit((prev) => ({ ...prev, rules }))}
          onSkills={(skills) => editor.edit((prev) => ({ ...prev, skills }))}
        />

        <AgentKnowledgeEditor
          disabledReason={editReason}
          slug={agent.agentSlug}
          status={loadStatus}
          onRetry={editor.retry}
        />
        <AgentTablesEditor
          disabledReason={editReason}
          slug={agent.agentSlug}
          status={loadStatus}
          onRetry={editor.retry}
        />
        <AgentChecksSection
          agent={agent}
          slug={agent.agentSlug}
          summary={summary}
          update={update}
        />

        <ConnectionsRouting
          node={node}
          parts={{ dataIntegration: false, requestPage: true, routing: false }}
        />

        <AgentInputsMappingSection node={node} />

        <ConnectionsRouting
          node={node}
          parts={{ dataIntegration: true, requestPage: false, routing: false }}
        />

        <SettingsSection
          icon='lucide:gauge'
          isOpen={open.scoring}
          title={t`Scoring & Thresholds`}
          onToggle={() => setOpen((o) => ({ ...o, scoring: !o.scoring }))}
        >
          <div className='space-y-3'>
            <div className='space-y-1.5'>
              <div className='text-12 font-medium text-gray-12'>
                {t`Confidence field`}
              </div>
              <InputSelect
                placeholder={t`Select a number output...`}
                rightSectionIcon='lucide:chevrons-up-down'
                clearable
                options={scalarProps.map((p) => ({
                  id: p.path,
                  name: p.label,
                }))}
                value={
                  agent.scoring?.confidencePath
                    ? {
                        id: agent.scoring.confidencePath,
                        name:
                          scalarProps.find(
                            (p) => p.path === agent.scoring?.confidencePath,
                          )?.label || agent.scoring.confidencePath,
                      }
                    : null
                }
                onChange={(val) =>
                  update((prev) => ({
                    ...prev,
                    scoring: {
                      ...prev.scoring,
                      confidencePath: val ? String(val.id) : undefined,
                    },
                  }))
                }
              />
            </div>
            <div className='grid grid-cols-2 gap-3'>
              <InputNumber
                decimalScale={2}
                description={t`0 to 1`}
                label={t`Auto-proceed at or above`}
                max={1}
                min={0}
                step={0.05}
                value={agent.scoring?.autoProceedAt ?? ''}
                allowDecimal
                onChange={(v) =>
                  update((prev) => ({
                    ...prev,
                    scoring: {
                      ...prev.scoring,
                      autoProceedAt: v === '' ? undefined : Number(v),
                    },
                  }))
                }
              />
              <InputNumber
                decimalScale={2}
                description={t`0 to 1`}
                label={t`Send to review below`}
                max={1}
                min={0}
                step={0.05}
                value={agent.scoring?.reviewBelow ?? ''}
                allowDecimal
                onChange={(v) =>
                  update((prev) => ({
                    ...prev,
                    scoring: {
                      ...prev.scoring,
                      reviewBelow: v === '' ? undefined : Number(v),
                    },
                  }))
                }
              />
            </div>
          </div>
        </SettingsSection>

        <ConnectionsRouting
          node={node}
          parts={{ dataIntegration: false, requestPage: false, routing: true }}
        />

        <div className='mt-2'>
          <AgentTestRun node={node} />
        </div>
      </div>
      {server && content ? (
        <AgentSaveBar
          dirty={editor.dirty}
          gated={server.gated}
          problems={editor.problems}
          save={editor.save}
          usedBy={server.usedBy}
          versions={
            <AgentVersionsPanel
              loadDiff={(from) => agentDraftApi.getDiff(agent.agentSlug, from)}
              pendingDraft={server.pendingDraft}
              versions={editor.history}
              onRollback={(n) => void editor.rollbackTo(n)}
            />
          }
          onReload={() => void editor.reload()}
          onSave={() => void editor.saveNow()}
        />
      ) : null}
    </div>
  )
}
