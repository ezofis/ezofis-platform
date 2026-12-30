import type { Node } from '@xyflow/react'
import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { requestApi } from '@/api/requests/requests'
import { agentDraftApi } from '@/api/v6/agentDraft'
import Button from '@/components/base/button/Button'
import ConfirmDialog from '@/components/base/ConfirmDialog'
import Icon from '@/components/base/icon/Icon'
import InputCheckbox from '@/components/base/inputs/InputCheckbox'
import InputNumber from '@/components/base/inputs/InputNumber'
import InputSegmentedControl from '@/components/base/inputs/InputSegmentedControl'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputSwitch from '@/components/base/inputs/InputSwitch'
import showToast from '@/components/base/toast/showToast'
import useStaffAccess from '@/hooks/useStaffAccess'
import authUserStore from '@/stores/authUserStore'
import cn from '@/utils/cn'
import { isAdminRole } from '@/utils/sessionPermissions'
import type { PanelChrome, PanelIssue, PanelTab } from '../panel-shell/types'
import { usePublishedAgents } from '../../hooks/useAgentBuilder'
import useAgentDraftEditor from '../../hooks/useAgentDraftEditor'
import useAgentWorkflowCopy from '../../hooks/useAgentWorkflowCopy'
import { useSamplePreviewOn } from '../../stores/useSamplePreviewStore'
import useWorkflowStore from '../../stores/useWorkflowStore'
import { savedWorkflowId } from '../../utils/agentCopyModel'
import { agentMastersQuery } from '../../utils/agentMasters'
import {
  defaultApResult,
  extractFormControls,
  isFormNoteOn,
  isOcrOn,
  validateAgentNode,
} from '../../utils/agentNode'
import { ToolPermissionsPreview } from '../agent/AgentExtrasPreviews'
import {
  ConfidencePreview,
  FailedChecksPreview,
  McpServersPreview,
  SamplePreviewSwitch,
} from '../agent/SamplePreviews'
import useAgentNode from '../agent/useAgentNode'
import useAgentStepFacts from '../agent/useAgentStepFacts'
import { ReasonsPreview, RequestPagePicture } from '../agent/UserViewPreviews'
import NodePanelShell from '../panel-shell/NodePanelShell'
import PanelCard from '../panel-shell/PanelCard'
import AgentChecksSection from './common/AgentChecksSection'
import AgentInputsMappingSection from './common/AgentInputsMappingSection'
import AgentInstructionSection from './common/AgentInstructionSection'
import AgentKnowledgeEditor from './common/AgentKnowledgeEditor'
import AgentMastersTable from './common/AgentMastersTable'
import { type LoadStatus } from './common/AgentReadOnlySections'
import AgentSaveBar, {
  type SaveKind,
  type SaveTarget,
} from './common/AgentSaveBar'
import AgentScopeSection from './common/AgentScopeSection'
import AgentSkillsSection from './common/AgentSkillsSection'
import AgentTablesEditor from './common/AgentTablesEditor'
import AgentToolsSection from './common/AgentToolsSection'
import AgentUserViewCards from './common/AgentUserViewCards'
import AgentVersionsPanel from './common/AgentVersionsPanel'
import ConnectionsRouting from './common/ConnectionsRouting'
import AgentRunPanel from './common/run-panel/AgentRunPanel'
import AgentTestView from './common/run-panel/AgentTestView'
import SettingCard from './common/SettingCard'
import SettingsSection from './common/SettingsSection'

type AgentTab = 'agent' | 'page' | 'results' | 'setup' | 'test' | 'tools'

// Problems about which agent runs and what it reads show on Setup; the rest (routes, thresholds) on Results.
const SETUP_ISSUE_CODES = new Set<string>([
  'invalid_input',
  'missing_agent',
  'pinned_version_missing',
  'unknown_control',
  'unknown_output_path',
  'unmapped_required_field',
])

export default function AgentNodeSettingsPanel({
  chrome,
  node,
}: {
  /** Draw the step in the tabbed panel shell. */
  chrome?: PanelChrome
  node: Node
}) {
  const { t } = useLingui()
  const [activeTab, setActiveTab] = useState<AgentTab>('setup')
  // Where the user was going (Save step, Cancel, Close, next/previous step) while the agent's instructions or skills had changes
  // that "Save step" does not save: they belong to the agent and are saved with the bar at the bottom.
  const [leaving, setLeaving] = useState<null | { go: () => void }>(null)
  const ctx = useAgentNode(node)
  const { agent, outgoing, repoint, summary, update, versions } = ctx
  const agents = usePublishedAgents()
  const copyApi = useAgentWorkflowCopy(agent.agentSlug)
  const workflowCopy = copyApi.copy
  const savedWfId = savedWorkflowId(
    String(useWorkflowStore((s) => s.workflowId) ?? ''),
  )
  // Who gets a save (Setup's "Changes apply to") and what it makes (the Agent tab's save bar). A step on its own copy starts on
  // "This workflow only"; "Make a copy" means this workflow only.
  const onOwnCopy = workflowCopy?.state === 'active'
  const [saveTarget, setSaveTarget] = useState<SaveTarget>('all')
  const [saveKind, setSaveKind] = useState<SaveKind>('publish')
  useEffect(() => {
    setSaveTarget(onOwnCopy ? 'workflow' : 'all')
    setSaveKind('publish')
  }, [onOwnCopy, agent.agentSlug])
  const role = authUserStore((s) => s.session?.role)
  const { isStaff } = useStaffAccess()
  const canPromote = isAdminRole(role) || isStaff
  // Making the copy can take a while: Save shows "Saving..." and a second click does nothing.
  const [copying, setCopying] = useState(false)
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
  const [moreOpen, setMoreOpen] = useState(false)
  const previewOn = useSamplePreviewOn()
  const facts = useAgentStepFacts(node.id, agent.agentSlug)
  // Agents released by EZOFIS (AP Invoice) load and edit here like any other agent (#965).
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

  // An agent with an AP result (AP Invoice) feeds the AP screens by default; a switch below turns it off.
  const apDefault = defaultApResult(agent, summary?.apResultPath)
  useEffect(() => {
    if (apDefault) update((prev) => ({ ...prev, apResult: apDefault }))
  }, [apDefault, update])

  const issues = validateAgentNode(agent, {
    controls: agent.form ? formQuery.data : undefined,
    ruleIds: outgoing.map((e) => e.id),
    summary,
  })
  const errors = issues.filter((i) => i.severity === 'error')
  // The step as it was when the panel opened, for the footer's "Edited" note.
  const openedAgentRef = useRef(JSON.stringify(agent))
  const edited =
    JSON.stringify(agent) !== openedAgentRef.current || editor.dirty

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

  const bannersBlock = (
    <>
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
    </>
  )
  const agentCard = (
    <>
      <SettingCard
        description={t`The published agent this step runs`}
        icon='lucide:bot'
        iconClassName='text-purple-10'
        title={t`Agent`}
      >
        <InputSelect
          options={agentOptions}
          rightSectionIcon='lucide:chevrons-up-down'
          searchable
          placeholder={
            agents.isLoading ? t`Loading agents...` : t`Select an agent...`
          }
          value={
            agent.agentSlug
              ? (agentOptions.find((o) => o.id === agent.agentSlug) ?? {
                  id: agent.agentSlug,
                  name: workflowCopy?.copyName || agent.agentSlug,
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
      </SettingCard>
    </>
  )
  const scopeBlock = (
    <>
      {agent.agentSlug ? (
        <AgentScopeSection
          agentSlug={agent.agentSlug}
          dirty={editor.dirty}
          pendingWorkflow={saveTarget === 'workflow'}
          agentName={
            agentOptions.find((o) => o.id === agent.agentSlug)?.name ||
            t`this agent`
          }
          onPending={(next) => {
            setSaveTarget(next)
            if (next === 'all') setSaveKind('publish')
          }}
          onRepoint={repoint}
        />
      ) : null}
    </>
  )
  const versionCard = (
    <>
      <SettingCard
        description={t`Which published version of the agent runs`}
        icon='lucide:git-branch'
        iconClassName='text-blue-10'
        title={t`Version`}
      >
        <InputSegmentedControl
          options={[
            { id: 'latest', name: t`Always the latest` },
            { id: 'pinned', name: t`Pin a version` },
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
      </SettingCard>
    </>
  )
  const timeoutCard = (
    <>
      <SettingCard
        description={t`Whole run, 10 to 3600 seconds.`}
        icon='lucide:timer'
        iconClassName='text-orange-10'
        title={t`Timeout (seconds)`}
      >
        <InputNumber
          allowDecimal={false}
          aria-label={t`Timeout (seconds)`}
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
      </SettingCard>
    </>
  )
  const autoStartCard = (
    <>
      <SettingCard
        description={t`Runs as soon as the request reaches this step`}
        icon='lucide:play'
        iconClassName='text-green-10'
        title={t`Start automatically`}
        action={
          <InputSwitch
            checked={agent.runMode !== 'on_request'}
            onChange={(checked) =>
              update((prev) => ({
                ...prev,
                runMode: checked ? 'auto' : 'on_request',
              }))
            }
          />
        }
      />
    </>
  )
  const apCard = (
    <>
      {summary?.apResultPath ? (
        <SettingCard
          description={t`Saves the agent's answer for the Accounts Payable screens: Decision Details, the AP list columns and the upload page with sample invoices.`}
          icon='lucide:receipt-text'
          iconClassName='text-primary-10'
          title={t`Accounts Payable screens`}
          action={
            <InputSwitch
              aria-label={t`Accounts Payable screens`}
              checked={agent.apResult?.enabled === true}
              data-testid='agent-ap-result-switch'
              onChange={(checked) =>
                update((prev) => ({
                  ...prev,
                  apResult: {
                    ...prev.apResult,
                    enabled: checked,
                    path: prev.apResult?.path || summary.apResultPath,
                  },
                }))
              }
            />
          }
        >
          {agent.apResult?.enabled ? (
            <InputCheckbox
              checked={agent.apResult.fileDocument === true}
              label={t`File the document in the repository with the answer (metadata and folder), as the AP agent does`}
              onChange={(checked) =>
                update((prev) => ({
                  ...prev,
                  apResult: {
                    enabled: true,
                    path: prev.apResult?.path || summary.apResultPath,
                    ...prev.apResult,
                    fileDocument: checked,
                  },
                }))
              }
            />
          ) : null}
        </SettingCard>
      ) : null}
    </>
  )
  const ocrCard = (
    <>
      <SettingCard
        description={t`Reads the text in image files and scanned PDF pages (OCR) before the agent runs. Turn off to read only files that already contain text.`}
        icon='lucide:scan-text'
        iconClassName='text-teal-10'
        title={t`Read images and scanned PDFs (OCR)`}
        action={
          <InputSwitch
            aria-label={t`Read images and scanned PDFs (OCR)`}
            checked={isOcrOn(agent)}
            data-testid='agent-ocr-switch'
            onChange={(checked) =>
              update((prev) => ({
                ...prev,
                inputs: { ...prev.inputs, ocr: checked ? 'auto' : 'off' },
              }))
            }
          />
        }
      />
    </>
  )
  const formNoteCard = (
    <>
      <SettingCard
        description={t`When a request comes in through the form (no email), the agent also reads the answers typed into the form. Fields that agents fill in are left out.`}
        icon='lucide:clipboard-list'
        iconClassName='text-teal-10'
        title={t`Read the form answers`}
        action={
          <InputSwitch
            aria-label={t`Read the form answers`}
            checked={isFormNoteOn(agent)}
            data-testid='agent-form-note-switch'
            onChange={(checked) =>
              update((prev) => ({
                ...prev,
                inputs: {
                  ...prev.inputs,
                  formNote: checked ? 'on' : 'off',
                },
              }))
            }
          />
        }
      />
    </>
  )
  const openBuilderRow = (
    <>
      <div className='flex justify-end'>
        <Button color='gray' size='sm' variant='outline' disabled>
          {t`Open agent in builder`}
        </Button>
      </div>
    </>
  )
  const basicCards = (
    <div className='flex flex-col gap-2.5 py-1'>
      {agentCard}
      {scopeBlock}
      {versionCard}
      {timeoutCard}
      {autoStartCard}
      {apCard}
      {ocrCard}
      {formNoteCard}
      {openBuilderRow}
    </div>
  )
  const instructionSection = (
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
  )
  const skillsSection = (
    <AgentSkillsSection
      disabledReason={editReason}
      failed={editor.isError}
      rules={content?.rules ?? []}
      skills={content?.skills ?? []}
      onRules={(rules) => editor.edit((prev) => ({ ...prev, rules }))}
      onSkills={(skills) => editor.edit((prev) => ({ ...prev, skills }))}
    />
  )
  const { data: masters = [] } = useQuery(agentMastersQuery(agent.agentSlug))
  const knowledgeSections = (
    <>
      <AgentKnowledgeEditor
        disabledReason={editReason}
        slug={agent.agentSlug}
        status={loadStatus}
        onRetry={editor.retry}
      />
      <AgentTablesEditor
        disabledReason={editReason}
        masterCount={masters.length}
        slug={agent.agentSlug}
        status={loadStatus}
        masters={(rows) => (
          <AgentMastersTable
            agent={agent}
            rows={rows}
            slug={agent.agentSlug}
            update={update}
          />
        )}
        onRetry={editor.retry}
      />
    </>
  )
  const checksSection = (
    <AgentChecksSection
      agent={agent}
      slug={agent.agentSlug}
      summary={summary}
      update={update}
    />
  )
  const scoringCards = (
    <div className='flex flex-col gap-2.5 py-1'>
      <SettingCard
        description={t`The number output that holds the agent's confidence`}
        icon='lucide:target'
        iconClassName='text-purple-10'
        title={t`Confidence field`}
      >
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
      </SettingCard>

      <SettingCard
        description={t`Values from 0 to 1`}
        icon='lucide:sliders-horizontal'
        iconClassName='text-blue-10'
        title={t`Thresholds`}
      >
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
      </SettingCard>
    </div>
  )
  // "Keep in this workflow only": make this workflow's copy, write the edits into it, then point the step at it.
  // The four cases: publish or copy (what) x all workflows or this one (who). "Only this workflow" is always this workflow's own copy, so
  // other workflows are never edited; on a copy, "all workflows" saves the copy and then makes it the shared agent's new version.
  const saveAgent = async () => {
    if (copying) return
    if (onOwnCopy) {
      const saved = await editor.saveNow()
      if (!saved || saveTarget !== 'all' || !workflowCopy || !canPromote) return
      try {
        await copyApi.promote.mutateAsync(workflowCopy.copySlug)
        showToast({
          message: t`Your changes now apply to every workflow that uses this agent.`,
          variant: 'success',
        })
      } catch {
        showToast({
          message: t`The changes are saved in this workflow's copy, but could not be applied to all workflows. Try again from the Setup tab.`,
          variant: 'error',
        })
      }
      return
    }
    if (saveTarget !== 'workflow' || !savedWfId) {
      await editor.saveNow()
      return
    }
    const fromSlug = agent.agentSlug
    setCopying(true)
    try {
      const made = await copyApi.make.mutateAsync({
        baseSlug: fromSlug,
        workflowId: savedWfId,
      })
      if (!(await editor.saveInto(made.copySlug))) return
      repoint(fromSlug, made.copySlug)
      showToast({
        message: t`This workflow now has its own copy with your changes. Save the workflow to keep it.`,
        variant: 'success',
      })
    } catch {
      showToast({
        message: t`The copy could not be made. Nothing was changed. Try again.`,
        variant: 'error',
      })
    } finally {
      setCopying(false)
    }
  }
  const saveBar = (
    <>
      {server && content ? (
        <AgentSaveBar
          dirty={editor.dirty}
          gated={server.gated}
          isCopy={onOwnCopy}
          kind={onOwnCopy ? 'publish' : saveKind}
          problems={editor.problems}
          save={copying ? { kind: 'saving' } : editor.save}
          target={saveTarget}
          usedBy={server.usedBy}
          copyBlockedReason={
            savedWfId
              ? ''
              : t`Save the workflow first to give it its own copy of this agent.`
          }
          scopeBlockedReason={
            onOwnCopy && saveTarget === 'all' && !canPromote
              ? t`Only an admin can apply a copy's changes to all workflows. Choose "This workflow only" on the Setup tab.`
              : ''
          }
          versions={
            <AgentVersionsPanel
              loadDiff={(from) => agentDraftApi.getDiff(agent.agentSlug, from)}
              pendingDraft={server.pendingDraft}
              versions={editor.history}
              onRollback={(n) => void editor.rollbackTo(n)}
            />
          }
          onKind={(next) => {
            setSaveKind(next)
            if (next === 'copy') setSaveTarget('workflow')
          }}
          onReload={() => void editor.reload()}
          onSave={() => void saveAgent()}
        />
      ) : null}
    </>
  )

  if (chrome) {
    const guard = (go: () => void) => () =>
      editor.dirty ? setLeaving({ go }) : go()
    const guardedChrome: PanelChrome = {
      ...chrome,
      onCancel: guard(chrome.onCancel),
      onClose: guard(chrome.onClose),
      onNext: chrome.onNext && guard(chrome.onNext),
      onPrev: chrome.onPrev && guard(chrome.onPrev),
    }
    const issuesForShell: PanelIssue<AgentTab>[] = errors.map((i) => ({
      message: i.message,
      tab: SETUP_ISSUE_CODES.has(i.code) ? 'setup' : 'results',
    }))
    const tabs: PanelTab<AgentTab>[] = [
      {
        id: 'setup',
        label: t`Setup`,
        state: agent.agentSlug ? 'done' : undefined,
      },
      { id: 'agent', label: t`Agent` },
      { id: 'tools', label: t`Tools` },
      // No route count: as in the design, Guardrails only gets a badge when something needs fixing.
      { id: 'results', label: t`Guardrails` },
      { id: 'page', label: t`User view` },
    ]
    const isTest = activeTab === 'test'
    const versionText =
      agent.versionPolicy === 'pinned' && agent.pinnedVersion
        ? `v${agent.pinnedVersion}`
        : latest
          ? `v${latest} · ${t`latest`}`
          : t`latest`
    const { otherWorkflows, previousStep } = facts
    const subtitle = [
      t`AI agent`,
      agent.agentSlug ? versionText : '',
      previousStep ? t`after ${previousStep}` : '',
    ]
      .filter(Boolean)
      .join(' · ')
    const usedLine =
      otherWorkflows === null
        ? ''
        : otherWorkflows === 0
          ? t`Not used in other workflows.`
          : otherWorkflows === 1
            ? t`Used in 1 other workflow.`
            : t`Used in ${otherWorkflows} other workflows.`
    const versionLine = [
      latest ? t`Latest published is v${latest}.` : '',
      usedLine,
    ]
      .filter(Boolean)
      .join(' ')
    return (
      <NodePanelShell
        activeTab={activeTab}
        chrome={guardedChrome}
        edited={edited}
        focused={isTest}
        issues={issuesForShell}
        subtitle={subtitle}
        tabs={tabs}
        footerActions={
          // In the Test view "Back to settings" sits at the top of the body, as in the design.
          isTest ? undefined : (
            <Button
              color='gray'
              disabled={!agent.agentSlug}
              icon='lucide:flask-conical'
              label={t`Test`}
              variant='outline'
              onClick={() => setActiveTab('test')}
            />
          )
        }
        saveBlockedReason={
          editor.dirty
            ? t`Save the agent changes first (Agent tab).`
            : undefined
        }
        onTabChange={setActiveTab}
      >
        {bannersBlock}

        {activeTab === 'setup' && (
          <>
            <PanelCard
              description={t`The published agent this step runs.`}
              icon='lucide:bot'
              title={t`Which agent runs here?`}
            >
              {agentCard}
              {scopeBlock}
            </PanelCard>
            {agent.agentSlug ? (
              <PanelCard
                description={versionLine || undefined}
                icon='lucide:git-branch'
                title={t`Agent version`}
              >
                {versionCard}
                {agent.versionPolicy !== 'pinned' && latest ? (
                  <p className='text-12 text-gray-10'>
                    {t`Runs v${latest} now and moves to new versions on its own.`}
                  </p>
                ) : null}
              </PanelCard>
            ) : null}
            <AgentInputsMappingSection
              node={node}
              split
              extraInputs={
                <>
                  {ocrCard}
                  {formNoteCard}
                </>
              }
            />
            <ConnectionsRouting
              node={node}
              parts={{
                dataIntegration: true,
                requestPage: false,
                routing: false,
              }}
            />
            <div className='flex flex-col gap-2.5'>
              <button
                aria-expanded={moreOpen}
                className='flex items-center gap-1.5 self-start rounded-lg px-1 py-1 text-13 font-medium text-gray-11 transition-colors hover:text-primary-9 active:scale-[0.98]'
                type='button'
                onClick={() => setMoreOpen((o) => !o)}
              >
                <Icon
                  name='lucide:chevron-right'
                  className={cn(
                    'size-4 transition-transform duration-200',
                    moreOpen && 'rotate-90',
                  )}
                />
                {t`More options`}
              </button>
              {moreOpen ? (
                <div className='animate-in fade-in slide-in-from-top-1 flex flex-col gap-2.5 duration-200'>
                  {timeoutCard}
                  {autoStartCard}
                  {apCard}
                  {openBuilderRow}
                </div>
              ) : null}
            </div>
          </>
        )}

        {(activeTab === 'agent' || activeTab === 'tools') && agent.agentSlug ? (
          <div className='flex items-start gap-2 rounded-lg border border-blue-6 bg-blue-2 p-3 text-12 text-blue-11'>
            <Icon className='mt-px size-4 shrink-0' name='lucide:info' />
            {t`Changes on this tab change the agent itself, not only this step. Save them with the bar below.`}
          </div>
        ) : null}

        {activeTab === 'agent' && (
          <>
            {instructionSection}
            {skillsSection}
            {saveBar}
            <SamplePreviewSwitch />
          </>
        )}

        {activeTab === 'tools' && (
          <>
            {knowledgeSections}
            <AgentToolsSection slug={agent.agentSlug} />
            {previewOn && <McpServersPreview />}
            {previewOn && <ToolPermissionsPreview />}
            {saveBar}
            <SamplePreviewSwitch />
          </>
        )}

        {activeTab === 'results' && (
          <>
            {previewOn && <FailedChecksPreview />}
            {checksSection}
            <PanelCard
              description={t`How sure the agent must be before the request moves on without a person.`}
              icon='lucide:gauge'
              title={t`Confidence threshold`}
            >
              {scoringCards}
            </PanelCard>
            {previewOn && (
              <ConfidencePreview
                current={agent.scoring?.autoProceedAt}
                onUse={(value) =>
                  update((prev) => ({
                    ...prev,
                    scoring: { ...prev.scoring, autoProceedAt: value },
                  }))
                }
              />
            )}
            <PanelCard
              description={t`Where the request goes for each result the agent gives.`}
              icon='lucide:git-branch'
              title={t`Outcome routing`}
            >
              <ConnectionsRouting
                node={node}
                bare
                parts={{
                  dataIntegration: false,
                  requestPage: false,
                  routing: true,
                }}
              />
            </PanelCard>
            <SamplePreviewSwitch />
          </>
        )}

        {activeTab === 'page' && (
          <>
            <RequestPagePicture
              node={node}
              tabTitle={agent.display?.tabTitle || chrome.title}
            />
            {previewOn && <ReasonsPreview />}
            <AgentUserViewCards node={node} generic />
            <SamplePreviewSwitch />
          </>
        )}

        {isTest && (
          <AgentTestView node={node} onBack={() => setActiveTab('setup')} />
        )}
        <ConfirmDialog
          cancelLabel={t`Go back and save them`}
          confirmLabel={t`Continue without them`}
          description={t`The instructions belong to the agent, so the step does not keep them. Save them with the bar at the bottom of the Agent tab first.`}
          opened={leaving !== null}
          title={t`Your changes to the agent are not saved yet`}
          variant='danger'
          onCancel={() => {
            setLeaving(null)
            setActiveTab('agent')
          }}
          onConfirm={() => {
            const go = leaving?.go
            setLeaving(null)
            go?.()
          }}
        />
      </NodePanelShell>
    )
  }

  return (
    <div className='h-full overflow-y-auto p-4' data-testid='agent-node-panel'>
      <div className='flex flex-col gap-1'>
        {bannersBlock}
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
          variant='premium'
          onToggle={() => setOpen((o) => ({ ...o, basic: !o.basic }))}
        >
          {basicCards}
        </SettingsSection>

        {instructionSection}

        {skillsSection}

        {knowledgeSections}
        {checksSection}
        <AgentToolsSection slug={agent.agentSlug} />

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
          variant='premium'
          onToggle={() => setOpen((o) => ({ ...o, scoring: !o.scoring }))}
        >
          {scoringCards}
        </SettingsSection>

        <ConnectionsRouting
          node={node}
          parts={{ dataIntegration: false, requestPage: false, routing: true }}
        />

        <div className='mt-2'>
          <AgentRunPanel node={node} />
        </div>
      </div>
      {saveBar}
    </div>
  )
}
