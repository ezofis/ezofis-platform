import type { Node } from '@xyflow/react'
import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useNodes } from '@xyflow/react'
import { type ReactNode, useMemo, useState } from 'react'
import { requestApi } from '@/api/requests/requests'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputText from '@/components/base/inputs/InputText'
import AiBrandIcon from '@/components/common/AiBrandIcon'
import useWorkflowStore from '../../../stores/useWorkflowStore'
import { extractFormControls, type FormControl } from '../../../utils/agentNode'
import { getNodeToolType, NODE_TOOL_TYPE } from '../../../utils/nodeToolTypes'
import useDefaultSectionOpen from '../../../utils/useDefaultSectionOpen'
import useAgentNode from '../../agent/useAgentNode'
import showNotConnected from '../../ask-ai/showNotConnected'
import PanelCard from '../../panel-shell/PanelCard'
import AgentFormMappingEditor from './AgentFormMappingEditor'
import SettingCard from './SettingCard'
import SettingsSection from './SettingsSection'

const TICKET_SOURCES = [
  'ticket.subject',
  'ticket.body',
  'ticket.from',
  'ticket.receivedAt',
]

const entries = (rec?: Record<string, string>) => Object.entries(rec || {})

/** Rewrites one key of a key -> value record, keeping order. */
export const renameKey = (
  rec: Record<string, string> | undefined,
  from: string,
  to: string,
): Record<string, string> =>
  Object.fromEntries(entries(rec).map(([k, v]) => [k === from ? to : k, v]))

/**
 * "Agent inputs & form mapping": what the agent receives (attachments, ticket
 * and form fields, earlier agent steps) and which form controls its output
 * fills. Separate from Data Integration (end-of-step sync).
 */
export default function AgentInputsMappingSection({
  extraInputs,
  node,
  split,
}: {
  /** More settings for the Inputs card (only with split). */
  extraInputs?: ReactNode
  node: Node
  /** Two cards, as in the step panel design: Inputs (context) and Output mapping. */
  split?: boolean
}) {
  const { t } = useLingui()
  const { agent, update } = useAgentNode(node)
  const nodes = useNodes()
  const workflowFormId = useWorkflowStore((state) => state.form)
  const defaultOpen = useDefaultSectionOpen()
  const [isOpen, setIsOpen] = useState(defaultOpen)

  const formId = agent.form?.formId || String(workflowFormId || '')
  const formQuery = useQuery({
    enabled: Boolean(formId),
    queryKey: ['agent-node-form-controls', formId],
    staleTime: 60_000,
    queryFn: async () =>
      extractFormControls((await requestApi.getForm(formId))?.formJson),
  })
  const controls: FormControl[] = useMemo(
    () => formQuery.data || [],
    [formQuery.data],
  )

  const agentSteps = nodes
    .filter(
      (n) =>
        n.id !== node.id &&
        getNodeToolType(n.data as any) === NODE_TOOL_TYPE.AGENT,
    )
    .map((n) => ({
      id: n.id,
      name: String((n.data as any)?.label || n.id),
    }))

  const fieldSources = [
    ...TICKET_SOURCES.map((s) => ({ id: s, name: s })),
    ...controls
      .filter((c) => !c.table)
      .map((c) => ({ id: `form.${c.id}`, name: `Form: ${c.label}` })),
  ]

  const inputRows = (
    <>
      {/* Attachments */}
      <SettingCard
        description={t`All attachments on the request are sent to the agent.`}
        icon='lucide:paperclip'
        title={t`Attachments`}
      >
        <p
          className='rounded-lg bg-orange-2 px-3 py-2 text-11 text-orange-11'
          data-testid='agent-scan-hint'
        >
          {t`Scanned documents are not read yet. A scanned file is reported as needing OCR and the request goes to review.`}
        </p>
      </SettingCard>

      {/* Fields */}
      <KeyValueRows
        addLabel={t`+ Add field`}
        icon='lucide:text-cursor-input'
        iconClassName='text-blue-10'
        keyPlaceholder={t`Input name`}
        options={fieldSources}
        rows={entries(agent.inputs?.fields)}
        title={t`Fields from the request`}
        valuePlaceholder={t`Source`}
        onChange={(rec) =>
          update((prev) => ({
            ...prev,
            inputs: { ...prev.inputs, fields: rec },
          }))
        }
      />

      {/* Steps */}
      <KeyValueRows
        addLabel={t`+ Add earlier step`}
        emptyHint={t`Use another Agent step's result, for example Document Preparation.`}
        icon='lucide:workflow'
        iconClassName='text-orange-10'
        keyPlaceholder={t`Input name`}
        options={agentSteps}
        rows={entries(agent.inputs?.steps)}
        title={t`Earlier agent steps`}
        valuePlaceholder={t`Step`}
        onChange={(rec) =>
          update((prev) => ({
            ...prev,
            inputs: { ...prev.inputs, steps: rec },
          }))
        }
      />
    </>
  )
  const mappedCount = (agent.form?.mapping || []).length

  if (split)
    return (
      <>
        <PanelCard
          description={t`Files and fields passed into the agent's context on every run.`}
          icon='lucide:arrow-down-to-line'
          title={t`Inputs (context)`}
        >
          {inputRows}
          {extraInputs}
        </PanelCard>
        <PanelCard
          description={t`Fill request fields from the agent's answer. Need to write to a table or another app? Use Update data on this or a later step.`}
          icon='lucide:arrow-up-from-line'
          title={t`Output mapping · ${mappedCount} mapped`}
        >
          <Button
            className='self-start'
            leftSection={<AiBrandIcon className='size-3.5' />}
            size='sm'
            variant='outline'
            onClick={showNotConnected}
          >
            {t`Auto-match with AI`}
          </Button>
          <AgentFormMappingEditor node={node} />
        </PanelCard>
      </>
    )

  return (
    <SettingsSection
      icon='lucide:arrow-left-right'
      isOpen={isOpen}
      title={t`Agent inputs & form mapping`}
      variant='premium'
      onToggle={() => setIsOpen(!isOpen)}
    >
      <div className='flex flex-col gap-2.5 py-1'>
        {inputRows}
        <AgentFormMappingEditor node={node} />
      </div>
    </SettingsSection>
  )
}

function KeyValueRows({
  addLabel,
  emptyHint,
  icon,
  iconClassName,
  keyPlaceholder,
  options,
  rows,
  title,
  valuePlaceholder,
  onChange,
}: {
  addLabel: string
  emptyHint?: string
  icon: string
  iconClassName: string
  keyPlaceholder: string
  options: Array<{ id: string; name: string }>
  rows: Array<[string, string]>
  title: string
  valuePlaceholder: string
  onChange: (rec: Record<string, string>) => void
}) {
  const toRec = (list: Array<[string, string]>) => Object.fromEntries(list)
  return (
    <SettingCard icon={icon} iconClassName={iconClassName} title={title}>
      {rows.length === 0 && emptyHint ? (
        <p className='text-11 text-gray-9'>{emptyHint}</p>
      ) : null}
      {rows.map(([key, value], i) => (
        <div
          className='grid grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)_auto] items-center gap-2'
          key={i}
        >
          <InputText
            placeholder={keyPlaceholder}
            value={key}
            onChange={(next) =>
              onChange(toRec(rows.map((r, j) => (j === i ? [next, r[1]] : r))))
            }
          />
          <InputSelect
            options={options}
            placeholder={valuePlaceholder}
            rightSectionIcon='lucide:chevrons-up-down'
            searchable
            value={
              value
                ? (options.find((o) => o.id === value) ?? {
                    id: value,
                    name: value,
                  })
                : null
            }
            onChange={(val) =>
              onChange(
                toRec(
                  rows.map((r, j) =>
                    j === i ? [r[0], String(val?.id ?? '')] : r,
                  ),
                ),
              )
            }
          />
          <IconButton
            ariaLabel='Remove'
            color='gray'
            icon='lucide:x'
            size='xs'
            type='button'
            variant='ghost'
            onClick={() => onChange(toRec(rows.filter((_, j) => j !== i)))}
          />
        </div>
      ))}
      <button
        className='text-12 font-medium text-primary-10 hover:underline'
        type='button'
        onClick={() => {
          let n = rows.length + 1
          while (rows.some(([k]) => k === `input${n}`)) n++
          onChange(toRec([...rows, [`input${n}`, '']]))
        }}
      >
        {addLabel}
      </button>
    </SettingCard>
  )
}
