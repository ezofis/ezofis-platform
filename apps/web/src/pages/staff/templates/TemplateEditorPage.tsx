import { useLingui } from '@lingui/react/macro'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import type { TemplateModule } from '@/api/v6/templates'
import type { Option } from '@/types/option'
import { importAgent } from '@/api/v6/agentLifecycle'
import { getV6ApiErrorMessage } from '@/api/v6/auth'
import {
  clearStaffTemplateDefinition,
  getStaffTemplateDefinition,
  listStaffTemplates,
  saveStaffTemplate,
  saveStaffTemplateDefinition,
} from '@/api/v6/templates'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import Icon from '@/components/base/icon/Icon'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputSwitch from '@/components/base/inputs/InputSwitch'
import InputText from '@/components/base/inputs/InputText'
import InputTextarea from '@/components/base/inputs/InputTextarea'
import Stepper from '@/components/base/Stepper'
import showToast from '@/components/base/toast/showToast'
import {
  TEMPLATE_ICON_KEYS,
  templateIcon,
} from '@/components/common/templates/moduleTemplates'
import { useFormStore } from '@/pages/form-builder/store/formStore'
import useSettingsTopbarStore from '@/pages/settings/stores/useSettingsTopbarStore'
import useWorkflowStore from '@/pages/workflows/stores/useWorkflowStore'
import ChipsInput from './ChipsInput'
import {
  BUILD_ROUTE,
  listDesignItems,
  PICKABLE,
  readDesignJson,
  readStartLinks,
} from './designSource'
import JsonTree from './JsonTree'
import StepsEditor from './StepsEditor'
import {
  emptyForm,
  iconLabel,
  joinSteps,
  MODULE_FIELDS,
  type TemplateForm,
  toForm,
} from './templateForm'
import useTemplateStudioStore, {
  type PendingDesign,
} from './useTemplateStudioStore'

const MODULES: TemplateModule[] = [
  'workflows',
  'agents',
  'folders',
  'forms',
  'tables',
]

/**
 * Staff console › Templates › Create / Edit: a full page in the same shape as the app's other create pages: a step list on the left and the
 * fields on the right. The last step has the Design box: open the real builder, or copy an existing item, then Save.
 */
const TemplateEditorPage = () => {
  const { t } = useLingui()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const search = useSearch({ strict: false }) as {
    edit?: string
    module?: string
  }
  const module: TemplateModule = MODULES.includes(
    search.module as TemplateModule,
  )
    ? (search.module as TemplateModule)
    : 'workflows'
  const editKey = search.edit && search.edit !== 'new' ? search.edit : null
  const fields = MODULE_FIELDS[module]
  const startStudio = useTemplateStudioStore((s) => s.start)
  const clearStudio = useTemplateStudioStore((s) => s.clear)
  const draft = useTemplateStudioStore((s) => s.draft)
  // The design that came back from a builder (or from an item picked below), shown at the bottom and saved with the card.
  const [pending, setPending] = useState<PendingDesign | undefined>(
    draft?.module === module ? draft.pending : undefined,
  )
  const [step, setStep] = useState(0)
  const [form, setForm] = useState<null | TemplateForm>(null)
  const [designItem, setDesignItem] = useState<null | Option>(null)
  // The saved design was removed here: do not read it back while the list still says it exists.
  const [designRemoved, setDesignRemoved] = useState(false)
  const pickable = PICKABLE.includes(module)

  const list = useQuery({
    queryKey: ['staff-templates', module],
    queryFn: () => listStaffTemplates(module),
  })

  const hasDesign = Boolean(
    editKey && list.data?.find((x) => x.key === editKey)?.hasDesign,
  )
  const items = useQuery({
    enabled: pickable,
    queryKey: ['template-design-items', module],
    refetchOnWindowFocus: 'always',
    retry: 3,
    retryDelay: 2000,
    queryFn: () => listDesignItems(module),
  })
  // A template that already has a design: show it, and let the builder open with it.
  useEffect(() => {
    if (!editKey || !hasDesign || pending || designRemoved) return
    let alive = true
    void getStaffTemplateDefinition(module, editKey).then((d) => {
      if (alive && d) setPending((cur) => cur ?? d)
    })
    return () => {
      alive = false
    }
  }, [editKey, hasDesign, module, pending, designRemoved])
  const clearDesign = useMutation({
    mutationFn: () => clearStaffTemplateDefinition(module, editKey ?? ''),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['staff-templates'] })
      showToast({ message: t`Saved design removed.`, variant: 'success' })
    },
  })

  useEffect(() => {
    if (form || !list.data) return
    // Coming back from a builder: the card is as it was typed, with the design read there.
    const mine =
      draft && draft.module === module
        ? draft.form.isNew
          ? editKey == null
          : draft.form.key === editKey
        : false
    if (mine && draft) {
      setForm(draft.form)
      setStep(2)
      return
    }
    if (editKey) {
      const found = list.data.find((x) => x.key === editKey)
      if (found) setForm(toForm(found))
    } else {
      setForm(emptyForm(Math.max(0, ...list.data.map((x) => x.sortOrder)) + 1))
    }
  }, [draft, editKey, form, list.data, module])

  const back = () =>
    navigate({ search: { module, section: 'templates' }, to: '/staff' })

  // The trail lives in the top bar, like the other create pages: Staff console > Templates > Create template.
  const isNewTemplate = form?.isNew ?? editKey == null
  useEffect(() => {
    const store = useSettingsTopbarStore.getState()
    store.setBreadcrumbs(
      [
        { key: 'staff', label: t`Staff console` },
        { key: 'templates', label: t`Templates` },
        { label: isNewTemplate ? t`Create template` : t`Edit template` },
      ],
      (key) => {
        void navigate({
          search: key === 'staff' ? {} : { module, section: 'templates' },
          to: '/staff',
        })
      },
    )
    return () => useSettingsTopbarStore.getState().reset()
  }, [isNewTemplate, module, navigate, t])

  const patch = (p: Partial<TemplateForm>) =>
    setForm((f) => (f ? { ...f, ...p } : f))

  const save = useMutation({
    mutationFn: async (f: TemplateForm) => {
      const saved = await saveStaffTemplate(module, f.key, {
        badge: f.badge,
        category: f.category,
        description: f.description,
        icon: f.icon,
        isActive: f.isActive,
        sortOrder: f.sortOrder,
        strip: joinSteps(module, f.steps),
        tags: f.tags,
        title: f.title,
      })
      if (pending) {
        const linked =
          module === 'workflows'
            ? await readStartLinks(pending.json)
            : undefined
        return saveStaffTemplateDefinition(module, f.key, {
          json: pending.json,
          linked,
          sourceId: pending.sourceId,
        })
      }
      return saved
    },
    onError: (e) =>
      showToast({
        message: getV6ApiErrorMessage(
          (e as { response?: { data?: unknown } }).response?.data,
          t`Could not save the template`,
        ),
        variant: 'error',
      }),
  })

  const finish = (f: TemplateForm) =>
    save.mutate(f, {
      onSuccess: () => {
        clearStudio()
        void queryClient.invalidateQueries({ queryKey: ['staff-templates'] })
        showToast({ message: t`Template saved.`, variant: 'success' })
        void back()
      },
    })

  /** Opens the module's own builder here. Nothing is saved yet: its Save template button brings the design back to this page. */
  const openBuilder = async (f: TemplateForm) => {
    const before = (await listDesignItems(module).catch(() => [])).map(
      (x) => x.id,
    )
    startStudio({ before, form: f, module, pending })
    const saved = pending?.json
    if (module === 'workflows') {
      const store = useWorkflowStore.getState()
      store.resetWorkflow()
      if (saved) {
        try {
          store.loadLegacyWorkflow(saved as never)
          store.setWorkflowStatus('draft')
        } catch {
          store.resetWorkflow()
        }
      }
      void navigate({
        params: { workflowId: 'new' },
        to: '/workflow-builder/$workflowId',
      })
      return
    }
    if (module === 'forms') {
      useFormStore.getState().resetForm()
      if (saved) useFormStore.getState().loadForm(saved)
    }
    if (module === 'agents' && saved && typeof saved === 'object') {
      // The saved definition opens as a scratch agent; Save template reads it back and removes it.
      try {
        const slug = `template-draft-${Math.random().toString(36).slice(2, 8)}`
        const created = await importAgent(
          JSON.stringify({ ...saved, agent: slug, name: `${f.title} (draft)` }),
        )
        void navigate({
          params: { slug: created.slug, tab: 'overview' },
          to: '/agents/$slug/$tab',
        })
        return
      } catch {
        showToast({
          message: t`Could not open the saved design. Opening a blank builder.`,
          variant: 'error',
        })
      }
    }
    const route = BUILD_ROUTE[module as keyof typeof BUILD_ROUTE]
    void navigate({ search: route.search, to: route.to } as never)
  }

  /** Reads an item that already exists and shows its design below. */
  const pickItem = async (o: null | Option) => {
    setDesignItem(o)
    if (!o) return
    try {
      setPending({
        json: await readDesignJson(module, String(o.id)),
        sourceId: String(o.id),
      })
    } catch {
      showToast({ message: t`Could not read the design.`, variant: 'error' })
    }
  }

  if (!form) return null

  const json = pending ? JSON.stringify(pending.json, null, 2) : ''
  const iconOptions = TEMPLATE_ICON_KEYS.map((k) => ({
    iconAsIndicator: true,
    iconKey: templateIcon(k),
    id: k,
    name: iconLabel(k),
    value: k,
  })) as Option[]
  const valid = Boolean(
    form.key &&
    form.title.trim() &&
    form.description.trim() &&
    form.category.trim(),
  )

  const hasCardStep = Boolean(fields.steps || fields.tags || fields.badge)
  const steps = [
    {
      description: t`Title, description and category`,
      icon: 'lucide:layout-template',
      id: 0,
      label: t`Template details`,
    },
    ...(hasCardStep
      ? [
          {
            description: t`What customers see on the card`,
            icon: 'lucide:list-checks',
            id: 1,
            label: t`On the card`,
          },
        ]
      : []),
    {
      description: t`Who can see it and how to design it`,
      icon: 'lucide:eye',
      id: hasCardStep ? 2 : 1,
      label: t`Visibility`,
    },
  ]
  const current = steps[Math.min(step, steps.length - 1)].id
  const lastId = steps[steps.length - 1].id
  const index = steps.findIndex((s) => s.id === current)

  return (
    <main className='flex h-full min-h-0 flex-col bg-surface'>
      <div className='flex min-h-0 flex-1'>
        <aside className='hidden w-[380px] shrink-0 border-r border-gray-4 p-6 md:block'>
          <Stepper
            active={index}
            orientation='vertical'
            steps={steps.map((s, i) => ({ ...s, clickable: true, id: i }))}
            setActive={(i) => setStep(steps[i]?.id ?? 0)}
          />
        </aside>

        <section className='flex min-h-0 flex-1 flex-col'>
          <div className='min-h-0 flex-1 overflow-y-auto px-10 py-8'>
            <div className='mx-auto max-w-3xl space-y-5'>
              {current === 0 && (
                <>
                  <InputText
                    label={t`Title`}
                    placeholder={t`Purchase Request`}
                    value={form.title}
                    required
                    onChange={(v) => patch({ title: v })}
                  />
                  <InputTextarea
                    label={t`Description`}
                    minRows={3}
                    placeholder={t`What the template does, in one or two sentences`}
                    value={form.description}
                    required
                    onChange={(v) => patch({ description: v })}
                  />
                  <div className='grid grid-cols-1 gap-4 md:grid-cols-2'>
                    <InputText
                      label={t`Category`}
                      placeholder={t`Finance`}
                      value={form.category}
                      required
                      onChange={(v) => patch({ category: v })}
                    />
                    <div className='flex items-end gap-2'>
                      <div className='min-w-0 flex-1'>
                        <InputSelect
                          label={t`Icon`}
                          options={iconOptions}
                          searchPlaceholder={t`Search icons`}
                          value={
                            iconOptions.find((o) => o.id === form.icon) ?? null
                          }
                          onChange={(o) => o && patch({ icon: String(o.id) })}
                        />
                      </div>
                      <span className='flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary-3 text-primary-11'>
                        <Icon
                          className='size-5'
                          name={templateIcon(form.icon)}
                        />
                      </span>
                    </div>
                  </div>
                </>
              )}

              {current === 1 && hasCardStep && (
                <>
                  {fields.steps && (
                    <StepsEditor
                      addLabel={t`Add step`}
                      hint={t`Shown on the card one after another, in this order.`}
                      placeholder={t`Step name`}
                      value={form.steps}
                      label={
                        module === 'tables'
                          ? t`Columns`
                          : module === 'folders'
                            ? t`Folder structure`
                            : t`Flow steps`
                      }
                      onChange={(steps2) => patch({ steps: steps2 })}
                    />
                  )}
                  {fields.tags && (
                    <ChipsInput
                      label={t`Includes`}
                      value={form.tags}
                      onChange={(tags) => patch({ tags })}
                    />
                  )}
                  {fields.badge && (
                    <InputText
                      label={t`Badge`}
                      value={form.badge}
                      placeholder={
                        module === 'agents' ? t`12 test cases` : t`9 fields`
                      }
                      onChange={(v) => patch({ badge: v })}
                    />
                  )}
                </>
              )}

              {current === lastId && (
                <>
                  <div className='flex items-center justify-between gap-4 rounded-xl border border-gray-4 bg-surface p-4'>
                    <div className='space-y-1'>
                      <div className='text-14 font-medium text-gray-12'>
                        {t`Show to customers`}
                      </div>
                      <div className='text-13 text-gray-11'>
                        {t`Hidden templates stay here but are not in the customers' gallery.`}
                      </div>
                    </div>
                    <InputSwitch
                      checked={form.isActive}
                      onChange={(v) => patch({ isActive: v })}
                    />
                  </div>
                  <div className='space-y-4 rounded-xl border border-gray-4 bg-surface p-5'>
                    <div>
                      <div className='text-15 font-semibold text-gray-12'>
                        {t`Design`}
                      </div>
                      <div className='mt-0.5 text-13 text-gray-11'>
                        {t`What customers get when they use this template. Without a design they get an empty copy.`}
                      </div>
                    </div>

                    {pending ? (
                      <div className='space-y-3'>
                        <div className='flex items-center justify-between gap-3 rounded-lg border border-green-6 bg-green-2 px-3 py-2.5'>
                          <div className='flex min-w-0 items-center gap-2.5'>
                            <Icon
                              className='size-5 shrink-0 text-green-11'
                              name='lucide:circle-check'
                            />
                            <div className='min-w-0'>
                              <div className='text-14 font-medium text-gray-12'>
                                {t`Design ready`}
                              </div>
                              <div className='text-12 text-gray-11'>
                                {t`It is stored with the template when you click Save.`}
                              </div>
                            </div>
                          </div>
                          <div className='flex shrink-0 items-center gap-2'>
                            <Button
                              color='gray'
                              icon='lucide:pencil'
                              iconClass='text-secondary-11'
                              label={t`Edit`}
                              size='sm'
                              variant='outline'
                              onClick={() => void openBuilder(form)}
                            />
                            <IconButton
                              color='red'
                              icon='lucide:trash-2'
                              tooltip={t`Remove design`}
                              variant='outline'
                              onClick={() => {
                                setPending(undefined)
                                setDesignItem(null)
                                setDesignRemoved(true)
                                if (hasDesign) clearDesign.mutate()
                              }}
                            />
                          </div>
                        </div>
                      </div>
                    ) : (
                      <div
                        className={
                          pickable
                            ? 'grid grid-cols-1 gap-3 md:grid-cols-2'
                            : 'grid grid-cols-1 gap-3'
                        }
                      >
                        <div className='flex flex-col justify-between gap-4 rounded-lg border border-gray-4 bg-surface-muted p-4'>
                          <div className='flex items-start gap-3'>
                            <span className='flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary-3 text-primary-11'>
                              <Icon className='size-5' name='lucide:hammer' />
                            </span>
                            <div>
                              <div className='text-14 font-medium text-gray-12'>
                                {t`Build a new one`}
                              </div>
                              <div className='text-13 text-gray-11'>
                                {t`Opens the builder. Build it, then click Save template there: the design comes back here.`}
                              </div>
                            </div>
                          </div>
                          <Button
                            className='w-full justify-center'
                            disabled={!valid}
                            icon='lucide:hammer'
                            label={t`Open builder`}
                            onClick={() => void openBuilder(form)}
                          />
                        </div>
                        {pickable && (
                          <div className='flex flex-col justify-between gap-4 rounded-lg border border-gray-4 bg-surface-muted p-4'>
                            <div className='flex items-start gap-3'>
                              <span className='flex size-9 shrink-0 items-center justify-center rounded-lg bg-secondary-3 text-secondary-11'>
                                <Icon
                                  className='size-5'
                                  name='lucide:copy-check'
                                />
                              </span>
                              <div>
                                <div className='text-14 font-medium text-gray-12'>
                                  {t`Use one you already built`}
                                </div>
                                <div className='text-13 text-gray-11'>
                                  {t`Pick an existing item. Its design is copied; the item is not changed.`}
                                </div>
                              </div>
                            </div>
                            <InputSelect
                              placeholder={t`Choose one`}
                              searchPlaceholder={t`Search`}
                              value={designItem}
                              options={(items.data ?? []).map((x) => ({
                                id: x.id,
                                name: x.name,
                                value: x.id,
                              }))}
                              onChange={(o) => void pickItem(o)}
                            />
                            {items.isError && (
                              <div className='flex items-center justify-between gap-3 text-13 text-red-11'>
                                <span>{t`Could not load the list.`}</span>
                                <Button
                                  color='gray'
                                  label={t`Try again`}
                                  size='sm'
                                  variant='outline'
                                  onClick={() => void items.refetch()}
                                />
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    )}

                    {hasDesign && !pending && !designRemoved && (
                      <div className='flex items-center justify-between gap-3 border-t border-gray-4 pt-3 text-13 text-gray-11'>
                        <span>{t`A design is already saved for this template.`}</span>
                        <Button
                          color='gray'
                          label={t`Remove saved design`}
                          loading={clearDesign.isPending}
                          size='sm'
                          variant='outline'
                          onClick={() => clearDesign.mutate()}
                        />
                      </div>
                    )}
                  </div>
                  {pending && (
                    <div className='space-y-3 rounded-xl border border-gray-4 bg-surface p-5'>
                      <div className='flex items-center justify-between gap-3'>
                        <div>
                          <div className='text-15 font-semibold text-gray-12'>
                            {t`Design JSON`}
                          </div>
                          <div className='mt-0.5 text-13 text-gray-11'>
                            {t`Exactly what is stored with the template.`}
                          </div>
                        </div>
                        <IconButton
                          color='gray'
                          icon='lucide:copy'
                          tooltip={t`Copy JSON`}
                          variant='outline'
                          onClick={() => {
                            void navigator.clipboard.writeText(json)
                            showToast({
                              message: t`JSON copied`,
                              variant: 'success',
                            })
                          }}
                        />
                      </div>
                      <div className='max-h-96 overflow-auto rounded-lg border border-gray-4 bg-surface-muted p-3 font-mono text-12'>
                        {pending.json !== undefined && (
                          <JsonTree value={pending.json} />
                        )}
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>

          <footer className='flex items-center justify-between gap-2 border-t border-gray-4 px-10 py-3'>
            <Button
              color='gray'
              label={t`Cancel`}
              variant='ghost'
              onClick={() => {
                clearStudio()
                void back()
              }}
            />
            <div className='flex items-center gap-2'>
              {index > 0 && (
                <Button
                  color='gray'
                  label={t`Back`}
                  variant='outline'
                  onClick={() => setStep(steps[index - 1].id)}
                />
              )}
              {current !== lastId && (
                <Button
                  label={t`Next`}
                  variant='outline'
                  onClick={() => setStep(steps[index + 1].id)}
                />
              )}
              {current === lastId && (
                <>
                  <Button
                    color='gray'
                    disabled={!valid}
                    label={t`Save`}
                    loading={save.isPending}
                    variant='outline'
                    onClick={() => finish(form)}
                  />
                </>
              )}
            </div>
          </footer>
        </section>
      </div>
    </main>
  )
}

export default TemplateEditorPage
