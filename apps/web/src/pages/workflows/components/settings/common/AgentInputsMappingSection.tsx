import type { Node } from '@xyflow/react'
import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useNodes } from '@xyflow/react'
import { useMemo, useState } from 'react'
import { requestApi } from '@/api/requests/requests'
import { agentBuilderApi } from '@/api/v6/agentBuilder'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputSelectMultiple from '@/components/base/inputs/InputSelectMultiple'
import InputSwitch from '@/components/base/inputs/InputSwitch'
import InputText from '@/components/base/inputs/InputText'
import InputTextarea from '@/components/base/inputs/InputTextarea'
import showToast from '@/components/base/toast/showToast'
import useWorkflowStore from '../../../stores/useWorkflowStore'
import {
  type AgentMappingEntry,
  extractFormControls,
  type FormControl,
  suggestMappingLocal,
} from '../../../utils/agentNode'
import { getNodeToolType, NODE_TOOL_TYPE } from '../../../utils/nodeToolTypes'
import useDefaultSectionOpen from '../../../utils/useDefaultSectionOpen'
import useAgentNode from '../../agent/useAgentNode'
import AgentMappingGrid from './AgentMappingGrid'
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
export default function AgentInputsMappingSection({ node }: { node: Node }) {
  const { t } = useLingui()
  const { agent, summary, update, versionId } = useAgentNode(node)
  const nodes = useNodes()
  const workflowFormId = useWorkflowStore((state) => state.form)
  const defaultOpen = useDefaultSectionOpen()
  const [isOpen, setIsOpen] = useState(defaultOpen)
  const [suggesting, setSuggesting] = useState(false)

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
  const properties = useMemo(() => summary?.properties || [], [summary])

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

  const mapping = agent.form?.mapping || []
  const setMapping = (next: AgentMappingEntry[]) =>
    update((prev) => ({
      ...prev,
      form: { ...(prev.form as any), formId, mapping: next },
    }))

  const suggest = async () => {
    setSuggesting(true)
    try {
      let suggestion: AgentMappingEntry[] = []
      try {
        const res = await agentBuilderApi.suggestMapping({
          agentSlug: agent.agentSlug,
          formId,
          versionId,
        })
        suggestion = res.mapping as AgentMappingEntry[]
      } catch {
        // Endpoint not available: match by name in the browser.
      }
      if (suggestion.length === 0) {
        suggestion = suggestMappingLocal(properties, controls, mapping)
      }
      const known = new Set(mapping.map((m) => m.path))
      const added = suggestion.filter((s) => !known.has(s.path))
      setMapping([...mapping, ...added])
      showToast({
        message:
          added.length > 0
            ? t`Added ${added.length} suggested mappings.`
            : t`No new matches found.`,
        variant: 'default',
      })
    } finally {
      setSuggesting(false)
    }
  }

  return (
    <SettingsSection
      icon='lucide:arrow-left-right'
      isOpen={isOpen}
      title={t`Agent inputs & form mapping`}
      onToggle={() => setIsOpen(!isOpen)}
    >
      <div className='space-y-4'>
        {/* Attachments */}
        <div className='space-y-1.5'>
          <div className='text-12 font-medium text-gray-12'>{t`Attachments`}</div>
          <p className='text-11 text-gray-9'>
            {t`All attachments on the request are sent to the agent.`}
          </p>
          <p
            className='bg-orange-2 text-orange-11 rounded-lg px-3 py-2 text-11'
            data-testid='agent-scan-hint'
          >
            {t`Scanned documents are not read yet. A scanned file is reported as needing OCR and the request goes to review.`}
          </p>
        </div>

        {/* Fields */}
        <KeyValueRows
          addLabel={t`+ Add field`}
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

        <InputTextarea
          description={t`Added to the agent's instructions for this step only.`}
          label={t`Step note`}
          maxLength={1000}
          rows={2}
          value={agent.inputs?.nodeNote || ''}
          onChange={(value) =>
            update((prev) => ({
              ...prev,
              inputs: { ...prev.inputs, nodeNote: value },
            }))
          }
        />

        {/* Form mapping */}
        <div className='space-y-2.5 border-t border-gray-3 pt-3'>
          <div className='flex items-center justify-between gap-3'>
            <div className='flex flex-col'>
              <span className='text-13 font-medium text-gray-12'>
                {t`Write results to the request form`}
              </span>
              <span className='text-11 text-gray-9'>
                {t`Fills the workflow form from the agent output.`}
              </span>
            </div>
            <InputSwitch
              checked={Boolean(agent.form)}
              disabled={!workflowFormId && !agent.form}
              onChange={(checked) =>
                update((prev) => ({
                  ...prev,
                  form: checked
                    ? {
                        formId: String(workflowFormId || ''),
                        mapping: [],
                        skipCalculated: true,
                      }
                    : null,
                }))
              }
            />
          </div>
          {!workflowFormId && !agent.form ? (
            <p className='text-11 text-gray-9'>
              {t`Select the workflow form in Workflow Settings first.`}
            </p>
          ) : null}

          {agent.form ? (
            <>
              {formQuery.isError ? (
                <p className='text-12 text-red-10'>
                  {t`Could not load the form's controls.`}
                </p>
              ) : null}
              <AgentMappingGrid
                controls={controls}
                mapping={mapping}
                properties={properties}
                onChange={setMapping}
              />
              <div className='flex flex-wrap gap-2'>
                <Button
                  color='primary'
                  disabled={!summary || controls.length === 0}
                  icon='lucide:wand-sparkles'
                  loading={suggesting}
                  size='sm'
                  variant='outline'
                  onClick={suggest}
                >
                  {t`Suggest mapping`}
                </Button>
                <Button
                  color='gray'
                  disabled={!summary}
                  icon='lucide:plus'
                  size='sm'
                  variant='ghost'
                  onClick={() =>
                    setMapping([
                      ...mapping,
                      { controlJsonId: '', kind: 'field', path: '' },
                    ])
                  }
                >
                  {t`Add row`}
                </Button>
              </div>

              <InputSelectMultiple
                label={t`Keep these fields if already filled (rerun)`}
                placeholder={t`Protected fields`}
                options={controls
                  .filter((c) => !c.table)
                  .map((c) => ({ id: c.id, name: c.label }))}
                value={(agent.form.protectedFields || []).map((id) => ({
                  id,
                  name: controls.find((c) => c.id === id)?.label || id,
                }))}
                onChange={(list) =>
                  update((prev) => ({
                    ...prev,
                    form: {
                      ...(prev.form as any),
                      protectedFields: list.map((o) => String(o.id)),
                    },
                  }))
                }
              />
              <div className='flex items-center justify-between gap-3'>
                <span className='text-12 text-gray-11'>
                  {t`Skip calculated fields`}
                </span>
                <InputSwitch
                  checked={agent.form.skipCalculated !== false}
                  onChange={(checked) =>
                    update((prev) => ({
                      ...prev,
                      form: { ...(prev.form as any), skipCalculated: checked },
                    }))
                  }
                />
              </div>
            </>
          ) : null}
        </div>
      </div>
    </SettingsSection>
  )
}

function KeyValueRows({
  addLabel,
  emptyHint,
  keyPlaceholder,
  options,
  rows,
  title,
  valuePlaceholder,
  onChange,
}: {
  addLabel: string
  emptyHint?: string
  keyPlaceholder: string
  options: Array<{ id: string; name: string }>
  rows: Array<[string, string]>
  title: string
  valuePlaceholder: string
  onChange: (rec: Record<string, string>) => void
}) {
  const toRec = (list: Array<[string, string]>) => Object.fromEntries(list)
  return (
    <div className='space-y-1.5'>
      <div className='text-12 font-medium text-gray-12'>{title}</div>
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
    </div>
  )
}
