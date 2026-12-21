import type { Node } from '@xyflow/react'
import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useMemo } from 'react'
import { getFormsListQueryOptions } from '@/api/form/queries'
import {
  agentMappingEditorApi,
  type FormSchema,
} from '@/api/v6/agentMappingEditor'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputSwitch from '@/components/base/inputs/InputSwitch'
import InputText from '@/components/base/inputs/InputText'
import showToast from '@/components/base/toast/showToast'
import useWorkflowStore from '../../../stores/useWorkflowStore'
import {
  emptyEntry,
  flattenOutput,
  missingControls,
  outputTitle,
  suggestEntries,
  unmappedRequired,
  withAgentExtras,
} from '../../../utils/agentMapping'
import {
  type AgentMappingEntry,
  type AgentNodeSettings,
} from '../../../utils/agentNode'
import useAgentNode from '../../agent/useAgentNode'
import AgentMappingPreview from './AgentMappingPreview'
import AgentMappingTable from './AgentMappingTable'

/** Form rows from the forms list answer, whatever grouping it has. */
export const collectForms = (
  data: unknown,
): Array<{ id: string; name: string }> => {
  const out: Array<{ id: string; name: string }> = []
  const seen = new Set<string>()
  const walk = (v: unknown, depth: number) => {
    if (depth > 4 || !v || typeof v !== 'object') return
    if (Array.isArray(v)) return v.forEach((x) => walk(x, depth + 1))
    const o = v as Record<string, unknown>
    if (o.id != null && typeof o.name === 'string' && !seen.has(String(o.id))) {
      seen.add(String(o.id))
      out.push({ id: String(o.id), name: o.name })
      return
    }
    Object.values(o).forEach((x) => walk(x, depth + 1))
  }
  walk(data, 0)
  return out
}

/**
 * For a step that is not an Agent Builder agent (e.g. the Prompt agent): its own
 * form settings and a fixed output schema instead of the agent version's.
 */
export interface MappingSource {
  form: FormSettings | undefined
  /** JSON schema of the step's answer, read like an agent's output schema. */
  outputSchema: unknown
  setForm: (form: FormSettings | undefined) => void
}

type FormSettings = NonNullable<AgentNodeSettings['form']>

/**
 * Pick the form the agent writes to, see what the form asks for, and say which
 * agent output fills which field. Stored as the node's `form` settings
 * (unchanged format), so existing workflows keep working.
 */
export default function AgentFormMappingEditor({
  node,
  source,
}: {
  node: Node
  source?: MappingSource
}) {
  const { t } = useLingui()
  const agentNode = useAgentNode(node)
  const agent: AgentNodeSettings = source
    ? ({ form: source.form } as AgentNodeSettings)
    : agentNode.agent
  const versionId = source ? null : agentNode.versionId
  const update = (fn: (prev: AgentNodeSettings) => AgentNodeSettings): void => {
    if (!source) return agentNode.update(fn)
    source.setForm(fn(agent).form ?? undefined)
  }
  const workflowFormId = useWorkflowStore((s) => s.form)
  const formId = agent.form?.formId || ''
  const form = agent.form

  const forms = useQuery({
    ...getFormsListQueryOptions(1, 200, '', []),
    staleTime: 60_000,
  })
  const formOptions = useMemo(
    () =>
      collectForms(
        (forms.data as { data?: unknown } | undefined)?.data ?? forms.data,
      ).map((f) => ({ id: f.id, name: f.name })),
    [forms.data],
  )
  const schemaQuery = useQuery<FormSchema>({
    enabled: Boolean(formId),
    queryKey: ['agent-mapping-form-schema', formId],
    staleTime: 30_000,
    queryFn: () => agentMappingEditorApi.getFormSchema(formId),
  })
  const outputQuery = useQuery({
    enabled: Boolean(versionId),
    queryKey: ['agent-mapping-output-schema', versionId],
    staleTime: 60_000,
    queryFn: () => agentMappingEditorApi.getOutputSchema(versionId!),
  })

  const schema = schemaQuery.data
  const outputs = useMemo(
    () =>
      withAgentExtras(
        flattenOutput(source ? source.outputSchema : outputQuery.data),
        schema?.agentFields || [],
      ),
    [outputQuery.data, schema, source],
  )

  const setForm = (patch: Partial<FormSettings>) =>
    update((prev) => ({
      ...prev,
      form: { ...(prev.form ?? { formId, mapping: [] }), ...patch },
    }))
  const mapping = form?.mapping || []
  const setMapping = (next: AgentMappingEntry[]) => setForm({ mapping: next })
  const series = form?.numberSeries || null

  const matchAll = () => {
    if (!schema) return
    const added = suggestEntries(outputs, schema, mapping)
    const addedCount = added.length
    setMapping([...mapping, ...added])
    showToast({
      message:
        added.length > 0
          ? t`Added ${addedCount} matching rows.`
          : t`No new matches found.`,
      variant: 'default',
    })
  }

  const filledByOther = [
    series?.controlJsonId || '',
    ...(series?.derived || []).map((d) => d.controlJsonId),
  ].filter(Boolean)
  const missingReq = schema
    ? unmappedRequired(schema, mapping, filledByOther)
    : []
  const drift = schema ? missingControls(schema, mapping) : []
  const fieldCount = schema?.fields.length ?? 0
  const driftCount = drift.length
  const calculated = (schema?.fields || []).filter((f) => f.computed)
  const textControls = (schema?.fields || []).filter(
    (f) => f.kind === 'field' && !f.computed,
  )
  const controlOpt = textControls.map((f) => ({
    id: f.controlJsonId,
    name: f.label,
  }))
  const outputOpt = outputs
    .filter((o) => o.kind === 'value')
    .map((o) => ({ id: o.path, name: outputTitle(o) }))

  return (
    <div
      className='animate-in fade-in space-y-3 rounded-xl bg-surface p-4 shadow-sm transition-shadow duration-200 hover:shadow-md'
      data-testid='agent-form-mapping'
    >
      <div className='flex items-center justify-between gap-3'>
        <div className='flex min-w-0 items-center gap-2.5'>
          <Icon
            className='h-4 w-4 shrink-0 stroke-[2] text-green-10'
            name='lucide:file-input'
          />
          <div className='flex min-w-0 flex-col space-y-1'>
            <span className='text-13 font-medium text-gray-12'>{t`Write results to a form`}</span>
            <span className='text-11 leading-tight text-gray-9'>{t`Fills form fields from what the agent finds.`}</span>
          </div>
        </div>
        <InputSwitch
          checked={Boolean(form)}
          disabled={!workflowFormId && !form}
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
      {!workflowFormId && !form ? (
        <p className='text-11 text-gray-9'>{t`Select the workflow form in Workflow Settings first.`}</p>
      ) : null}

      {form ? (
        <>
          <InputSelect
            label={t`Form`}
            options={formOptions}
            placeholder={t`Choose a form`}
            rightSectionIcon='lucide:chevrons-up-down'
            searchable
            value={
              formOptions.find((o) => o.id === formId) ??
              (formId ? { id: formId, name: t`Selected form` } : null)
            }
            onChange={(v) => setForm({ formId: String(v?.id ?? '') })}
          />

          {schemaQuery.isError ? (
            <p className='text-12 text-red-10'>{t`Could not read this form.`}</p>
          ) : null}
          {schema && schema.fields.length === 0 ? (
            <p className='text-12 text-orange-11'>{t`This form has no fields to fill.`}</p>
          ) : null}

          {schema ? (
            <>
              <p className='text-11 text-gray-9'>
                {t`The form has ${fieldCount} fields.`}
                {calculated.length > 0
                  ? ` ${t`The form calculates:`} ${calculated.map((c) => c.label).join(', ')}.`
                  : ''}
              </p>

              {drift.length > 0 ? (
                <p className='text-12 text-red-10' data-testid='mapping-drift'>
                  {t`${driftCount} mapped field(s) are no longer on the form. Fix or remove those rows.`}
                </p>
              ) : null}

              <AgentMappingTable
                form={schema}
                mapping={mapping}
                outputs={outputs}
                protectedFields={form.protectedFields || []}
                skipCalculated={form.skipCalculated !== false}
                onChange={setMapping}
                onProtectedChange={(ids) => setForm({ protectedFields: ids })}
              />

              <div className='flex flex-wrap gap-2'>
                <Button
                  color='primary'
                  disabled={outputs.length === 0}
                  icon='lucide:wand-sparkles'
                  size='sm'
                  variant='outline'
                  onClick={matchAll}
                >
                  {t`Match all by name`}
                </Button>
                <Button
                  color='gray'
                  icon='lucide:plus'
                  size='sm'
                  variant='ghost'
                  onClick={() => setMapping([...mapping, emptyEntry()])}
                >
                  {t`Add row`}
                </Button>
              </div>

              {missingReq.length > 0 ? (
                <p
                  className='rounded-lg bg-orange-2 px-3 py-2 text-11 text-orange-11'
                  data-testid='mapping-required'
                >
                  {t`Required on the form and not filled by the agent:`}{' '}
                  {missingReq.map((f) => f.label).join(', ')}
                </p>
              ) : null}

              <div className='flex items-center justify-between gap-3'>
                <span className='text-12 text-gray-11'>{t`Do not write fields the form calculates`}</span>
                <InputSwitch
                  checked={form.skipCalculated !== false}
                  onChange={(checked) => setForm({ skipCalculated: checked })}
                />
              </div>

              <div className='space-y-1.5 border-t border-gray-3 pt-2.5'>
                <div className='text-12 font-medium text-gray-12'>{t`Request number`}</div>
                <p className='text-11 text-gray-9'>{t`Give each request a number from a series, once. A rerun keeps the number.`}</p>
                <div className='grid grid-cols-2 gap-2'>
                  <InputSelect
                    options={controlOpt}
                    placeholder={t`Form field for the number`}
                    rightSectionIcon='lucide:chevrons-up-down'
                    value={
                      controlOpt.find((o) => o.id === series?.controlJsonId) ??
                      null
                    }
                    onChange={(v) =>
                      setForm({
                        numberSeries: v
                          ? {
                              controlJsonId: String(v.id),
                              derived: series?.derived,
                              name: series?.name || '',
                            }
                          : null,
                      })
                    }
                  />
                  <InputText
                    disabled={!series}
                    placeholder={t`Series name`}
                    value={series?.name || ''}
                    onChange={(name) =>
                      series && setForm({ numberSeries: { ...series, name } })
                    }
                  />
                </div>
                {series ? (
                  <div className='space-y-1.5'>
                    {(series.derived || []).map((d, i) => (
                      <div
                        className='grid grid-cols-[minmax(0,1fr)_5rem_minmax(0,1fr)_minmax(0,1fr)_auto] items-center gap-1.5'
                        key={i}
                      >
                        <InputSelect
                          options={controlOpt}
                          placeholder={t`Other number field`}
                          rightSectionIcon='lucide:chevrons-up-down'
                          value={
                            controlOpt.find((o) => o.id === d.controlJsonId) ??
                            null
                          }
                          onChange={(v) =>
                            setDerived(i, {
                              ...d,
                              controlJsonId: String(v?.id ?? ''),
                            })
                          }
                        />
                        <InputText
                          placeholder={t`Suffix`}
                          value={d.suffix}
                          onChange={(suffix) => setDerived(i, { ...d, suffix })}
                        />
                        <InputSelect
                          options={outputOpt}
                          placeholder={t`Only when`}
                          rightSectionIcon='lucide:chevrons-up-down'
                          searchable
                          value={
                            outputOpt.find((o) => o.id === d.whenPath) ??
                            (d.whenPath
                              ? { id: d.whenPath, name: d.whenPath }
                              : null)
                          }
                          onChange={(v) =>
                            setDerived(i, {
                              ...d,
                              whenPath: String(v?.id ?? ''),
                            })
                          }
                        />
                        <InputText
                          placeholder={t`equals (any value if empty)`}
                          value={d.whenEquals || ''}
                          onChange={(whenEquals) =>
                            setDerived(i, {
                              ...d,
                              whenEquals: whenEquals || undefined,
                            })
                          }
                        />
                        <button
                          className='text-12 text-gray-10 hover:underline'
                          type='button'
                          onClick={() =>
                            setForm({
                              numberSeries: {
                                ...series,
                                derived: (series.derived || []).filter(
                                  (_, j) => j !== i,
                                ),
                              },
                            })
                          }
                        >
                          {t`Remove`}
                        </button>
                      </div>
                    ))}
                    <button
                      className='text-12 font-medium text-primary-10 hover:underline'
                      type='button'
                      onClick={() =>
                        setForm({
                          numberSeries: {
                            ...series,
                            derived: [
                              ...(series.derived || []),
                              { controlJsonId: '', suffix: '', whenPath: '' },
                            ],
                          },
                        })
                      }
                    >
                      {t`+ Add a number built from this one (for example -Q2)`}
                    </button>
                  </div>
                ) : null}
              </div>
            </>
          ) : null}

          <div className='border-t border-gray-3 pt-2.5'>
            <AgentMappingPreview agent={agent} />
          </div>
        </>
      ) : null}
    </div>
  )

  function setDerived(
    i: number,
    next: NonNullable<
      NonNullable<FormSettings['numberSeries']>['derived']
    >[number],
  ) {
    if (!series) return
    setForm({
      numberSeries: {
        ...series,
        derived: (series.derived || []).map((d, j) => (j === i ? next : d)),
      },
    })
  }
}
