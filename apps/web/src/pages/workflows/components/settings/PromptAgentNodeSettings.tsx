import type { Node } from '@xyflow/react'
import { useLingui } from '@lingui/react/macro'
import { useEdges, useNodes, useReactFlow } from '@xyflow/react'
import { useState } from 'react'
import type { PromptAgentStep } from '@/api/v6/promptAgentPrompts'
import type { Option } from '@/types/option'
import Icon from '@/components/base/icon/Icon'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputSwitch from '@/components/base/inputs/InputSwitch'
import useWorkflowStore from '@/pages/workflows/stores/useWorkflowStore'
import type { AgentNodeSettings } from '../../utils/agentNode'
import PanelCard from '../panel-shell/PanelCard'
import AgentFormMappingEditor from './common/AgentFormMappingEditor'
import ConnectionsRouting from './common/ConnectionsRouting'
import SettingsSection from './common/SettingsSection'
import PromptAgentPromptCard from './PromptAgentPromptCard'

/** Saved on the node as `promptAgent` and written to the workflow JSON block settings as is. */
export interface PromptAgentSettings {
  /** Answer -> request form fields, in the Agent node's form mapping shape. */
  form?: FormSettings
  /** Answer -> next block: `when` SUCCEEDED is the Success route, "*" the Failure route. */
  routes?: { to: string; when: string }[]
  /** Which prompt of the table to use: `classification` or `ocr_to_json`. */
  step?: string
}

type FormSettings = NonNullable<AgentNodeSettings['form']>

/** `*` is the Failure route: every answer that is not a success, and a failed run. */
const FAILURE = '*'

const text = (title: string) => ({ title, type: 'string' })
/** What each step answers (saved on the ticket), for the "fill request fields" mapping. */
const OUTPUT_SCHEMA: Record<PromptAgentStep, unknown> = {
  classification: {
    properties: {
      'classification': {
        properties: {
          documentType: text('Document type'),
          reason: text('Reason'),
        },
        title: 'Classification',
        type: 'object',
      },
      'Classification Status': text('Classification Status'),
      'ERROR CODE': text('ERROR CODE'),
      'finished_at': text('Finished at'),
    },
    type: 'object',
  },
  ocr_to_json: {
    properties: {
      'ERROR CODE': text('ERROR CODE'),
      'Extraction Status': text('Extraction Status'),
      'finished_at': text('Finished at'),
    },
    type: 'object',
  },
}

export default function PromptAgentNodeSettings({
  node: initialNode,
}: {
  node: Node
}) {
  const { t } = useLingui()
  const { setNodes } = useReactFlow()
  const liveNodes = useNodes()
  const edges = useEdges()
  const workflowId = useWorkflowStore((s) => s.workflowId)
  const [openSetup, setOpenSetup] = useState(true)
  const [openPrompt, setOpenPrompt] = useState(true)
  const [openRoutes, setOpenRoutes] = useState(true)
  const workflowFormId = useWorkflowStore((s) => s.form)

  const currentNode =
    liveNodes.find((n) => n.id === initialNode?.id) ?? initialNode
  const settings = ((currentNode?.data as { promptAgent?: PromptAgentSettings })
    ?.promptAgent || {}) as PromptAgentSettings
  const step = (
    settings.step === 'ocr_to_json' || settings.step === 'classification'
      ? settings.step
      : null
  ) as PromptAgentStep | null

  const save = (next: PromptAgentSettings) =>
    setNodes((nodes) =>
      nodes.map((n) =>
        n.id === currentNode?.id
          ? { ...n, data: { ...n.data, promptAgent: { ...settings, ...next } } }
          : n,
      ),
    )

  // Name the step after the prompt it runs while it still has the default name.
  const chooseStep = (value: PromptAgentStep | undefined) =>
    setNodes((nodes) =>
      nodes.map((n) => {
        if (n.id !== currentNode?.id) return n
        const label = String((n.data as { label?: string }).label || '')
        const isDefault =
          !label || label === 'New Step' || label.startsWith('Prompt agent')
        return {
          ...n,
          data: {
            ...n.data,
            ...(isDefault && value
              ? {
                  label:
                    value === 'classification'
                      ? 'Prompt agent - Classification'
                      : 'Prompt agent - OCR to JSON',
                }
              : {}),
            promptAgent: { ...settings, routes: [], step: value },
          },
        }
      }),
    )

  const stepOptions: Option[] = [
    { id: 'classification', name: t`Classification` },
    { id: 'ocr_to_json', name: t`OCR to JSON` },
  ]

  const savedWorkflowId =
    workflowId && String(workflowId) !== 'new' ? String(workflowId) : null

  // ---- Outcome routes ----
  const targets: Option[] = edges
    .filter((e) => e.source === currentNode?.id)
    .map((e) => {
      const target = liveNodes.find((n) => n.id === e.target)
      return {
        id: e.target,
        name: String(
          (target?.data as { label?: string } | undefined)?.label || e.target,
        ),
      }
    })
    .filter((v, i, all) => all.findIndex((x) => x.id === v.id) === i)

  const routeFor = (when: string): Option | null => {
    const to = settings.routes?.find((r) => r.when === when)?.to
    if (!to) return null
    return targets.find((o) => o.id === to) || { id: to, name: t`Missing step` }
  }
  const setRoute = (when: string, to: string | undefined) => {
    const others = (settings.routes || []).filter((r) => r.when !== when)
    save({ routes: to ? [...others, { to, when }] : others })
  }

  // Both steps: Success and Failure. Classification succeeds only for an invoice.
  const routeRows = [
    {
      hint:
        step === 'ocr_to_json'
          ? t`The invoice fields were read`
          : t`The file is an invoice`,
      label: t`Success`,
      when: 'SUCCEEDED',
    },
    {
      hint:
        step === 'ocr_to_json'
          ? t`The fields could not be read`
          : t`Any other document type, or the run failed`,
      label: t`Failure`,
      when: FAILURE,
    },
  ]

  const mappingOn = Boolean(settings.form)
  const setForm = (form: FormSettings | undefined) => save({ form })

  return (
    <div className='flex flex-col gap-4'>
      <>
        <SettingsSection
          icon='lucide:settings-2'
          isOpen={openSetup}
          title='Basic Setup'
          variant='premium'
          onToggle={() => setOpenSetup((v) => !v)}
        >
          <PanelCard
            description={t`Classification finds the document type. OCR to JSON reads the invoice fields.`}
            title={t`Which prompt runs here?`}
          >
            <InputSelect
              aria-label={t`Prompt agent step`}
              options={stepOptions}
              placeholder={t`Choose a step`}
              value={stepOptions.find((o) => o.id === step) ?? null}
              required
              onChange={(o) =>
                chooseStep(o ? (String(o.id) as PromptAgentStep) : undefined)
              }
            />
          </PanelCard>

          {step ? (
            <PanelCard
              description={t`Fills request fields from the step's answer, like an agent step.`}
              title={t`Output mapping`}
              action={
                <InputSwitch
                  aria-label={t`Write results to a form`}
                  checked={mappingOn}
                  disabled={!workflowFormId && !mappingOn}
                  onChange={(checked) =>
                    setForm(
                      checked
                        ? {
                            formId: String(workflowFormId || ''),
                            mapping: [],
                            skipCalculated: true,
                          }
                        : undefined,
                    )
                  }
                />
              }
            >
              {mappingOn ? (
                <AgentFormMappingEditor
                  node={currentNode}
                  source={{
                    form: settings.form,
                    outputSchema: OUTPUT_SCHEMA[step],
                    setForm,
                  }}
                />
              ) : (
                <p className='text-12 text-wf-muted'>
                  {workflowFormId
                    ? t`Off. Turn it on to fill fields such as Classification Status or Finished at.`
                    : t`The workflow has no form yet.`}
                </p>
              )}
            </PanelCard>
          ) : null}
        </SettingsSection>

        {step ? (
          <SettingsSection
            icon='lucide:message-square-code'
            isOpen={openPrompt}
            title='Prompt'
            variant='premium'
            onToggle={() => setOpenPrompt((v) => !v)}
          >
            <PromptAgentPromptCard
              nodeId={String(currentNode?.id || '')}
              step={step}
              workflowId={savedWorkflowId}
            />
          </SettingsSection>
        ) : null}

        {step ? (
          <SettingsSection
            icon='lucide:route'
            isOpen={openRoutes}
            title='Outcome routes'
            variant='premium'
            onToggle={() => setOpenRoutes((v) => !v)}
          >
            <PanelCard
              description={t`Pick the next step for each result. Connect this step to the next steps on the canvas first.`}
              title={t`Outcome routes`}
            >
              {targets.length === 0 ? (
                <p className='rounded-lg bg-wf-warning-bg px-3 py-2 text-12 text-wf-warning'>
                  {t`This step has no outgoing routes yet. Connect it to the next step on the canvas.`}
                </p>
              ) : null}
              <div className='flex flex-col gap-2'>
                {routeRows.map((row) => (
                  <div
                    className='grid grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)] items-center gap-2'
                    key={row.when}
                  >
                    <div className='flex min-w-0 items-start gap-2'>
                      <Icon
                        className={
                          row.when === FAILURE
                            ? 'mt-0.5 size-4 shrink-0 text-wf-error'
                            : 'mt-0.5 size-4 shrink-0 text-wf-success'
                        }
                        name={
                          row.when === FAILURE
                            ? 'lucide:circle-x'
                            : 'lucide:circle-check'
                        }
                      />
                      <div className='min-w-0'>
                        <div className='truncate text-13 font-medium text-wf-ink'>
                          {row.label}
                        </div>
                        <div className='truncate text-11 text-wf-muted'>
                          {row.hint}
                        </div>
                      </div>
                    </div>
                    <InputSelect
                      aria-label={row.label}
                      options={targets}
                      placeholder={t`Select route...`}
                      rightSectionIcon='lucide:chevrons-up-down'
                      value={routeFor(row.when)}
                      clearable
                      onChange={(o) =>
                        setRoute(row.when, o?.id ? String(o.id) : undefined)
                      }
                    />
                  </div>
                ))}
              </div>
            </PanelCard>
          </SettingsSection>
        ) : null}

        {/* Success / Failure above decide the next step, so the generic route rows are left out. */}
        <ConnectionsRouting
          node={currentNode as Parameters<typeof ConnectionsRouting>[0]['node']}
          parts={{ dataIntegration: true, requestPage: true, routing: false }}
        />
      </>
    </div>
  )
}
