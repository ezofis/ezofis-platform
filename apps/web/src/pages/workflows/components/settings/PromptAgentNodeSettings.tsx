import type { Node } from '@xyflow/react'
import { useLingui } from '@lingui/react/macro'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEdges, useNodes, useReactFlow } from '@xyflow/react'
import { useEffect, useState } from 'react'
import type { Option } from '@/types/option'
import {
  getPromptAgentPrompt,
  type PromptAgentStep,
  savePromptAgentPrompt,
} from '@/api/v6/promptAgentPrompts'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputTextarea from '@/components/base/inputs/InputTextarea'
import showToast from '@/components/base/toast/showToast'
import useWorkflowStore from '@/pages/workflows/stores/useWorkflowStore'
import ConnectionsRouting from './common/ConnectionsRouting'
import SettingsSection from './common/SettingsSection'

/** Saved on the node as `promptAgent` and written to the workflow JSON block settings as is. */
export interface PromptAgentSettings {
  /** Answer -> next block. `when` "*" is the failure route (every other answer). */
  routes?: { to: string; when: string }[]
  /** Which prompt of the table to use: `classification` or `ocr_to_json`. */
  step?: string
}

/** The labels the classification prompt answers with, and the OCR to JSON result. */
const OUTCOMES: Record<PromptAgentStep, string[]> = {
  classification: [
    'INVOICE',
    'CREDIT_NOTE',
    'STATEMENT',
    'TERMS',
    'BOL',
    'PACKING_LIST',
    'BLANK',
    'OTHER',
  ],
  ocr_to_json: ['SUCCEEDED'],
}
const FAILURE = '*'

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
  const queryClient = useQueryClient()
  const [openSetup, setOpenSetup] = useState(true)
  const [openPrompt, setOpenPrompt] = useState(true)
  const [openRoutes, setOpenRoutes] = useState(true)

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

  // ---- Prompt (saved in the prompt table for this workflow and step) ----
  const savedWorkflowId =
    workflowId && String(workflowId) !== 'new' ? String(workflowId) : null
  const promptQuery = useQuery({
    enabled: Boolean(savedWorkflowId && step),
    queryKey: ['prompt-agent-prompt', savedWorkflowId, step],
    staleTime: 0,
    queryFn: () =>
      getPromptAgentPrompt(String(savedWorkflowId), step as PromptAgentStep),
  })
  const savedPrompt = promptQuery.data?.prompt ?? ''
  const [draft, setDraft] = useState('')
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    setDraft(savedPrompt)
  }, [savedPrompt])
  const changed = draft !== savedPrompt

  const savePrompt = async () => {
    if (!savedWorkflowId || !step) return
    setSaving(true)
    try {
      await savePromptAgentPrompt(savedWorkflowId, step, draft)
      await queryClient.invalidateQueries({
        queryKey: ['prompt-agent-prompt', savedWorkflowId, step],
      })
      showToast({ message: t`Prompt saved.`, variant: 'success' })
    } catch (error) {
      showToast({
        message:
          error instanceof Error
            ? error.message
            : t`Could not save the prompt.`,
        variant: 'error',
      })
    } finally {
      setSaving(false)
    }
  }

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

  let promptStatus = t`No prompt saved yet`
  if (promptQuery.isLoading) promptStatus = t`Loading...`
  else if (changed) promptStatus = t`Not saved yet`
  else if (savedPrompt) promptStatus = t`Saved`

  return (
    <div className='flex h-full flex-col'>
      <div className='flex-1 space-y-4 overflow-y-auto p-4'>
        <SettingsSection
          icon='lucide:settings-2'
          isOpen={openSetup}
          title='Basic Setup'
          variant='premium'
          onToggle={() => setOpenSetup((v) => !v)}
        >
          <div className='rounded-xl bg-surface p-4 shadow-sm'>
            <InputSelect
              description={t`Classification finds the document type. OCR to JSON reads the invoice fields.`}
              label={t`Prompt agent step`}
              options={stepOptions}
              placeholder={t`Choose a step`}
              value={stepOptions.find((o) => o.id === step) ?? null}
              required
              onChange={(o) =>
                chooseStep(o ? (String(o.id) as PromptAgentStep) : undefined)
              }
            />
          </div>
        </SettingsSection>

        {step ? (
          <SettingsSection
            icon='lucide:message-square-code'
            isOpen={openPrompt}
            title='Prompt'
            variant='premium'
            onToggle={() => setOpenPrompt((v) => !v)}
          >
            <div className='space-y-3 rounded-xl bg-surface p-4 shadow-sm'>
              {savedWorkflowId ? (
                <>
                  <InputTextarea
                    description={t`Used for this workflow only. The file's text is sent after it.`}
                    disabled={promptQuery.isLoading}
                    label={t`Prompt text`}
                    maxRows={18}
                    minRows={8}
                    placeholder={t`Write the instructions for this step...`}
                    value={draft}
                    autosize
                    onChange={setDraft}
                  />
                  {promptQuery.isError ? (
                    <p className='text-12 text-red-11'>
                      {promptQuery.error instanceof Error
                        ? promptQuery.error.message
                        : t`Could not load the prompt.`}
                    </p>
                  ) : null}
                  <div className='flex items-center justify-between'>
                    <span className='text-11 text-gray-9'>{promptStatus}</span>
                    <Button
                      disabled={!changed || !draft.trim()}
                      label={t`Save prompt`}
                      loading={saving}
                      size='sm'
                      onClick={savePrompt}
                    />
                  </div>
                </>
              ) : (
                <p className='rounded-lg bg-orange-2 px-3 py-2 text-12 text-orange-11'>
                  {t`Save the workflow first, then add the prompt here.`}
                </p>
              )}
            </div>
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
            <div className='space-y-3 rounded-xl bg-surface p-3.5 shadow-sm'>
              <div className='flex items-start gap-2.5'>
                <Icon
                  className='mt-0.5 h-4 w-4 stroke-[2] text-primary-10'
                  name='lucide:route'
                />
                <span className='text-11 leading-tight text-gray-9'>
                  {t`Pick the next step for each result. Connect this step to the next steps on the canvas first.`}
                </span>
              </div>

              {targets.length === 0 ? (
                <p className='rounded-lg bg-orange-2 px-3 py-2 text-12 text-orange-11'>
                  {t`This step has no outgoing routes yet. Connect it to the next step on the canvas.`}
                </p>
              ) : null}

              <div className='space-y-2'>
                {OUTCOMES[step].map((outcome) => (
                  <div
                    className='grid grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)] items-center gap-2'
                    key={outcome}
                  >
                    <span className='truncate text-12 font-medium text-gray-12'>
                      {outcome}
                    </span>
                    <InputSelect
                      options={targets}
                      placeholder={t`Select route...`}
                      rightSectionIcon='lucide:chevrons-up-down'
                      value={routeFor(outcome)}
                      clearable
                      onChange={(o) =>
                        setRoute(outcome, o?.id ? String(o.id) : undefined)
                      }
                    />
                  </div>
                ))}
              </div>

              <div className='space-y-1.5 border-t border-gray-3 pt-3'>
                <div className='text-12 font-medium text-gray-12'>
                  {t`Failure route`}
                </div>
                <InputSelect
                  options={targets}
                  placeholder={t`Select route...`}
                  rightSectionIcon='lucide:chevrons-up-down'
                  value={routeFor(FAILURE)}
                  clearable
                  onChange={(o) =>
                    setRoute(FAILURE, o?.id ? String(o.id) : undefined)
                  }
                />
                <p className='text-11 text-gray-9'>
                  {t`Used when the run fails, or when a result has no route above.`}
                </p>
              </div>
            </div>
          </SettingsSection>
        ) : null}

        <ConnectionsRouting
          node={currentNode as Parameters<typeof ConnectionsRouting>[0]['node']}
        />
      </div>
    </div>
  )
}
