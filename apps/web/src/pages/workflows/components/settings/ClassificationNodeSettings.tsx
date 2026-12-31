import type { Node } from '@xyflow/react'
import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useEdges, useNodes, useReactFlow } from '@xyflow/react'
import { useState } from 'react'
import type { Option } from '@/types/option'
import { requestApi } from '@/api/requests/requests'
import { tuneClassificationCategory } from '@/api/v6/classificationCategories'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputSwitch from '@/components/base/inputs/InputSwitch'
import InputText from '@/components/base/inputs/InputText'
import Combobox from '@/components/base/inputs/select/Combobox'
import useWorkflowStore from '@/pages/workflows/stores/useWorkflowStore'
import {
  type ClassificationCategory,
  type ClassificationSettings,
  formFieldLabels,
  MAX_CATEGORIES,
  OTHER,
  readClassification,
  readsOf,
  UNSURE,
} from '../../utils/classificationNode'
import PanelCard from '../panel-shell/PanelCard'
import ConnectionsRouting from './common/ConnectionsRouting'
import SettingsSection from './common/SettingsSection'

/** Settings of the Classification step: what to read, the user's categories, and the next step for each result. */
export default function ClassificationNodeSettings({
  node: initialNode,
}: {
  node: Node
}) {
  const { t } = useLingui()
  const { setNodes } = useReactFlow()
  const nodes = useNodes()
  const edges = useEdges()
  const formId = useWorkflowStore((s) => s.form)
  const [open, setOpen] = useState({ routes: true, setup: true })
  const [search, setSearch] = useState('')
  const [draft, setDraft] = useState<null | {
    description: string
    label: string
  }>(null)

  const node = nodes.find((n) => n.id === initialNode.id) ?? initialNode
  const settings = readClassification(node.data)
  const categories = settings.categories ?? []
  const reads = readsOf(settings, nodes)

  /** Changes the step's settings from what they are now: preparing a category ends after about half a minute. */
  const change = (
    next: (now: ClassificationSettings) => Partial<ClassificationSettings>,
  ) =>
    setNodes((all) =>
      all.map((n) => {
        if (n.id !== node.id) return n
        const now = readClassification(n.data)
        return {
          ...n,
          data: {
            ...n.data,
            classification: { ...now, ...reads, ...next(now) },
          },
        }
      }),
    )

  // ---- What to check ----
  const { data: labels = [], isError: fieldsFailed } = useQuery({
    enabled: Boolean(formId) && reads.readForm,
    queryKey: ['classification-form-fields', formId],
    queryFn: async () =>
      formFieldLabels((await requestApi.getForm(String(formId)))?.formJson),
  })
  const fieldOptions: Option[] = [
    ...new Set([...labels, ...(settings.fields ?? [])]),
  ].map((label) => ({ id: label, name: label }))

  // ---- Categories ----
  const presets: ClassificationCategory[] = [
    { id: 'invoice', label: t`Invoice` },
    { id: 'enquiry', label: t`Enquiry` },
    { id: 'purchase_order', label: t`Purchase order` },
    { id: 'receipt', label: t`Receipt` },
    { id: 'contract', label: t`Contract` },
    { id: 'resume', label: t`Resume` },
    { id: 'claim', label: t`Claim` },
  ].filter((p) => !categories.some((c) => c.id === p.id))
  const full = categories.length >= MAX_CATEGORIES

  const addCategory = (category: ClassificationCategory) =>
    change((now) => ({ categories: [...(now.categories ?? []), category] }))
  const removeCategory = (id: string) =>
    change((now) => ({
      categories: now.categories?.filter((c) => c.id !== id),
      routes: now.routes?.filter((r) => r.when !== id),
    }))
  const updateCategory = (id: string, next: Partial<ClassificationCategory>) =>
    change((now) => ({
      categories: now.categories?.map((c) =>
        c.id === id ? { ...c, ...next } : c,
      ),
    }))
  const prepare = ({ description = '', id, label }: ClassificationCategory) => {
    updateCategory(id, { error: undefined, status: 'preparing' })
    tuneClassificationCategory(label, description)
      .then(({ excludes, question, threshold }) =>
        updateCategory(id, { excludes, question, status: 'ready', threshold }),
      )
      .catch((error: Error) =>
        updateCategory(id, { error: error.message, status: 'failed' }),
      )
  }
  const createCategory = () => {
    if (!draft) return
    const category: ClassificationCategory = {
      description: draft.description.trim(),
      id: `custom:${Date.now().toString(36)}`,
      label: draft.label.trim(),
      status: 'preparing',
    }
    addCategory(category)
    setDraft(null)
    prepare(category)
  }
  const draftLabel = draft?.label.trim().toLowerCase()
  const nameTaken = categories.some((c) => c.label.toLowerCase() === draftLabel)

  // ---- Routes ----
  const targets: Option[] = [
    ...new Set(edges.filter((e) => e.source === node.id).map((e) => e.target)),
  ].map((id) => ({
    id,
    name: String(nodes.find((n) => n.id === id)?.data?.label || id),
  }))
  const routeFor = (when: string): null | Option => {
    const to = settings.routes?.find((r) => r.when === when)?.to
    if (!to) return null
    return targets.find((o) => o.id === to) ?? { id: to, name: t`Missing step` }
  }
  const setRoute = (when: string, to?: string) =>
    change((now) => ({
      routes: [
        ...(now.routes ?? []).filter((r) => r.when !== when),
        ...(to ? [{ to, when }] : []),
      ],
    }))
  const results = [
    ...categories.map((c) => ({ hint: '', id: c.id, label: c.label })),
    { hint: t`No category fits`, id: OTHER, label: t`Other` },
    {
      hint: t`Too close to call, no readable text, or the check is not available`,
      id: UNSURE,
      label: t`Unsure`,
    },
  ]

  return (
    <div className='flex flex-col gap-4'>
      <SettingsSection
        icon='lucide:settings-2'
        isOpen={open.setup}
        title='Basic Setup'
        variant='premium'
        onToggle={() => setOpen((o) => ({ ...o, setup: !o.setup }))}
      >
        <PanelCard
          description={t`The email itself is checked on the mail step. This step checks what came with the request.`}
          title={t`What to check`}
        >
          <InputSwitch
            checked={reads.readFile}
            label={t`Attachment text (OCR)`}
            onChange={(readFile) => change(() => ({ readFile }))}
          />
          <InputSwitch
            checked={reads.readForm}
            label={t`Form fields`}
            onChange={(readForm) => change(() => ({ readForm }))}
          />
          {reads.readForm && formId ? (
            <Combobox
              aria-label={t`Form fields to check`}
              placeholder={t`All filled fields`}
              search={search}
              variant='multiple'
              clearable
              searchable
              options={fieldOptions.filter((o) =>
                o.name.toLowerCase().includes(search.trim().toLowerCase()),
              )}
              value={fieldOptions.filter((o) =>
                settings.fields?.includes(String(o.id)),
              )}
              onChange={(chosen: Option[]) =>
                change(() => ({ fields: chosen.map((o) => String(o.id)) }))
              }
              onSearch={setSearch}
            />
          ) : null}
          {fieldsFailed ? (
            <p className='text-12 text-wf-error'>
              {t`The form fields could not be loaded. All filled fields are checked.`}
            </p>
          ) : null}
          {!reads.readFile && !reads.readForm ? (
            <p className='rounded-lg bg-wf-warning-bg px-3 py-2 text-12 text-wf-warning'>
              {t`Turn on at least one, or every request goes to Unsure.`}
            </p>
          ) : null}
        </PanelCard>

        <PanelCard
          description={t`EZOFIS Decide picks the one that fits. Add your own with a name and a sentence.`}
          title={t`Categories`}
        >
          {categories.map(({ label, ...c }) => (
            <div
              className='animate-in fade-in flex items-center gap-2 rounded-lg border border-wf-line px-3 py-2 duration-150'
              key={c.id}
            >
              <div className='min-w-0 flex-1'>
                <div className='truncate text-13 font-medium text-wf-ink'>
                  {label}
                </div>
                {c.status === 'preparing' ? (
                  <div className='text-12 text-wf-muted'>{t`Preparing, about half a minute…`}</div>
                ) : c.status === 'failed' ? (
                  <div className='text-12 text-wf-warning'>
                    {t`Not prepared. It is checked against its description.`}
                  </div>
                ) : c.description ? (
                  <div className='truncate text-12 text-wf-muted'>
                    {c.description}
                  </div>
                ) : null}
              </div>
              {c.status === 'failed' || c.status === 'preparing' ? (
                <Button
                  color='gray'
                  label={t`Try again`}
                  size='sm'
                  variant='ghost'
                  onClick={() => prepare({ ...c, label })}
                />
              ) : null}
              <IconButton
                ariaLabel={t`Remove ${label}`}
                color='gray'
                icon='lucide:x'
                variant='ghost'
                onClick={() => removeCategory(c.id)}
              />
            </div>
          ))}

          {full ? (
            <p className='text-12 text-wf-muted'>
              {t`A step can have ${MAX_CATEGORIES} categories.`}
            </p>
          ) : draft ? (
            <div className='animate-in fade-in flex flex-col gap-2 rounded-lg border border-wf-line p-3 duration-150'>
              <InputText
                aria-label={t`Category name`}
                placeholder={t`e.g. Lease`}
                value={draft.label}
                onChange={(label) =>
                  setDraft({ ...draft, label: label.slice(0, 60) })
                }
              />
              {nameTaken ? (
                <p className='text-12 text-wf-error'>
                  {t`This name is used already.`}
                </p>
              ) : null}
              <InputText
                aria-label={t`What counts as this category`}
                placeholder={t`Describe it in a sentence, e.g. A rental agreement for a property.`}
                value={draft.description}
                onChange={(description) =>
                  setDraft({ ...draft, description: description.slice(0, 500) })
                }
              />
              <div className='flex justify-end gap-2'>
                <Button
                  color='gray'
                  label={t`Cancel`}
                  size='md'
                  variant='ghost'
                  onClick={() => setDraft(null)}
                />
                <Button
                  label={t`Create category`}
                  size='md'
                  disabled={
                    !draftLabel ||
                    nameTaken ||
                    draft.description.trim().length < 10
                  }
                  onClick={createCategory}
                />
              </div>
            </div>
          ) : (
            <div className='flex flex-wrap gap-2'>
              {presets.map((p) => (
                <Button
                  color='gray'
                  icon='lucide:plus'
                  key={p.id}
                  label={p.label}
                  size='sm'
                  variant='outline'
                  onClick={() => addCategory(p)}
                />
              ))}
              <Button
                icon='lucide:plus'
                label={t`New category`}
                size='sm'
                variant='outline'
                onClick={() => setDraft({ description: '', label: '' })}
              />
            </div>
          )}
        </PanelCard>
      </SettingsSection>

      <SettingsSection
        icon='lucide:route'
        isOpen={open.routes}
        title='Outcome routes'
        variant='premium'
        onToggle={() => setOpen((o) => ({ ...o, routes: !o.routes }))}
      >
        <PanelCard
          description={t`Pick the next step for each result. A request whose result has no route stays on this step.`}
          title={t`Outcome routes`}
        >
          {targets.length === 0 ? (
            <p className='rounded-lg bg-wf-warning-bg px-3 py-2 text-12 text-wf-warning'>
              {t`This step has no outgoing routes yet. Connect it to the next step on the canvas.`}
            </p>
          ) : null}
          {results.map(({ label, ...r }) => (
            <div
              className='grid grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)] items-center gap-2'
              key={r.id}
            >
              <div className='min-w-0'>
                <div className='truncate text-13 font-medium text-wf-ink'>
                  {label}
                </div>
                {r.hint ? (
                  <div className='text-11 text-wf-muted'>{r.hint}</div>
                ) : null}
              </div>
              <InputSelect
                aria-label={t`Next step for ${label}`}
                options={targets}
                placeholder={t`Select route...`}
                rightSectionIcon='lucide:chevrons-up-down'
                value={routeFor(r.id)}
                clearable
                onChange={(o) =>
                  setRoute(r.id, o?.id ? String(o.id) : undefined)
                }
              />
            </div>
          ))}
        </PanelCard>
      </SettingsSection>

      {/* The routes above decide the next step, so the generic route rows are left out. */}
      <ConnectionsRouting
        node={node as Parameters<typeof ConnectionsRouting>[0]['node']}
        parts={{ dataIntegration: true, requestPage: true, routing: false }}
      />
    </div>
  )
}
