import { useLingui } from '@lingui/react/macro'
import IconButton from '@/components/base/button/IconButton'
import InputLabel from '@/components/base/inputs/InputLabel'
import InputNumber from '@/components/base/inputs/InputNumber'
import InputSegmentedControl from '@/components/base/inputs/InputSegmentedControl'
import InputSelect from '@/components/base/inputs/InputSelect'
import Input from '@/components/base/inputs/InputText'
import SortableContainer from '@/components/base/sortable/SortableContainer'
import SortableItem from '@/components/base/sortable/SortableItem'
import cn from '@/utils/cn'
import useWorkflowStore from '../../stores/useWorkflowStore'
import {
  DEFAULT_MULTI_FORM_QUESTION,
  extraFormOptions,
  mainFormOptions,
  maxPickError,
  type MultiFormSettings,
  optionalForms,
  sameFormId,
  withMaxPick,
} from '../../utils/multiForm'

export interface WorkflowFormOption {
  id: number | string
  name: string
  description?: string
  /** Form Type: WORKFLOW (main form) or EXTRA (extra form); empty for older forms. */
  type?: null | string
}

interface Props {
  forms: WorkflowFormOption[]
  /** Set when a save was blocked by the multi-form settings. */
  error?: string
}

/**
 * Workflow Settings → "Number of forms". One form keeps today's Form picker (rendered by the parent);
 * More than one form lets a request carry several forms, one tab each. The first form is the main
 * form (a Workflow form, always filled; preview and request title come from it), the rest are
 * sub forms (Form Type Sub Form only).
 */
const MultiFormSettingsSection = ({ error, forms }: Props) => {
  const { t } = useLingui()
  const multiForm = useWorkflowStore((s) => s.multiForm)
  const form = useWorkflowStore((s) => s.form)
  const setMultiForm = useWorkflowStore((s) => s.setMultiForm)

  const update = (patch: Partial<MultiFormSettings>) =>
    setMultiForm({ ...multiForm, ...patch })

  const nameOf = (id: string) =>
    forms.find((f) => sameFormId(f.id, id))?.name || t`Form not found`
  const descriptionOf = (id: string) =>
    forms.find((f) => sameFormId(f.id, id))?.description || ''

  const mainForm = multiForm.forms[0]
  const extraForms = multiForm.forms.slice(1)
  const inWorkflow = (id: unknown) =>
    multiForm.forms.some((m) => sameFormId(m.formId, id))

  const mainOptions = mainFormOptions(forms, mainForm?.formId)
    .filter(
      (f) =>
        sameFormId(f.id, mainForm?.formId) ||
        !extraForms.some((m) => sameFormId(m.formId, f.id)),
    )
    .map((f) => ({ id: f.id, name: f.name }))

  const addOptions = extraFormOptions(
    forms,
    multiForm.forms.map((f) => f.formId),
  )
    .filter((f) => !inWorkflow(f.id))
    .map((f) => ({ id: f.id, name: f.name }))

  // The main form is always filled: the request title and preview come from it.
  const setMainForm = (id: number | string) =>
    update({ forms: [{ formId: String(id), required: true }, ...extraForms] })

  const formCount = extraForms.length
  const optionalCount = optionalForms(multiForm).length
  const pickError = maxPickError(multiForm)
  const showPickSettings = optionalCount > 0

  const modeOptions = [
    { id: 'single', name: t`One form` },
    { id: 'multi', name: t`More than one form` },
  ]

  const switchMode = (multi: boolean) => {
    if (!multi) {
      update({ enabled: false })
      return
    }
    // Start the list with the form already picked, so nothing is lost.
    const seeded =
      multiForm.forms.length === 0 && form
        ? [{ formId: String(form), required: true }]
        : multiForm.forms
    update({ enabled: true, forms: seeded })
  }

  return (
    <div className='flex flex-col gap-3'>
      <div className='flex flex-col gap-1.5'>
        <InputLabel label={t`Number of forms`} />
        <InputSegmentedControl
          options={modeOptions}
          value={modeOptions[multiForm.enabled ? 1 : 0]}
          onChange={(o) => switchMode(o.id === 'multi')}
        />
        <p className='text-12 text-gray-10'>
          {multiForm.enabled
            ? t`Each request can have several forms, and each form opens as its own tab.`
            : t`Each request has one form, the same as today.`}
        </p>
      </div>

      {multiForm.enabled && (
        <div className='animate-in fade-in flex flex-col gap-4 rounded-lg border border-gray-3 bg-gray-1 p-3 duration-200'>
          <InputSelect
            description={t`Every request fills it. The preview and request title come from this form.`}
            label={t`Main form`}
            options={mainOptions}
            placeholder={t`Select`}
            required
            searchable
            value={
              mainForm
                ? { id: mainForm.formId, name: nameOf(mainForm.formId) }
                : null
            }
            onChange={(o) => {
              if (o) setMainForm(o.id)
            }}
          />

          <div className='flex flex-col gap-1.5'>
            <div className='flex items-center justify-between gap-2'>
              <InputLabel label={t`Sub forms`} required />
              <span className='text-12 text-gray-9'>
                {formCount === 1 ? t`1 form` : t`${formCount} forms`}
              </span>
            </div>
            <p className='text-12 text-gray-10'>
              {t`Each one opens as its own tab after the main form. Drag a form to move it.`}
            </p>

            <SortableContainer
              constrainToParent={false}
              items={extraForms.map((f) => f.formId)}
              onItemsChange={(ids) =>
                update({
                  forms: [
                    ...(mainForm ? [mainForm] : []),
                    ...ids
                      .map((id) => extraForms.find((f) => f.formId === id))
                      .filter((f): f is NonNullable<typeof f> => Boolean(f)),
                  ],
                })
              }
            >
              <div className='flex flex-col gap-1.5'>
                {extraForms.map((item) => (
                  <SortableItem
                    className='rounded-lg border border-gray-3 bg-surface py-1.5 pr-2 pl-1 shadow-xs transition-colors hover:border-primary-5'
                    handlerPosition='before'
                    id={item.formId}
                    key={item.formId}
                  >
                    <div className='flex min-w-0 flex-1 items-center gap-2'>
                      <div className='min-w-0 flex-1'>
                        <div className='truncate text-13 font-medium text-gray-12'>
                          {nameOf(item.formId)}
                        </div>
                        {descriptionOf(item.formId) && (
                          <div className='truncate text-12 text-gray-10'>
                            {descriptionOf(item.formId)}
                          </div>
                        )}
                      </div>
                      <button
                        title={t`Click to switch between Required and Optional`}
                        type='button'
                        className={cn(
                          'shrink-0 rounded-full border px-2.5 py-0.5 text-12 font-medium transition-all active:scale-95',
                          item.required
                            ? 'border-red-6 bg-red-3 text-red-11 hover:bg-red-4'
                            : 'border-gray-4 bg-gray-2 text-gray-11 hover:bg-gray-3',
                        )}
                        onClick={() =>
                          update({
                            forms: multiForm.forms.map((f) =>
                              f.formId === item.formId
                                ? { ...f, required: !f.required }
                                : f,
                            ),
                          })
                        }
                      >
                        {item.required ? t`Required` : t`Optional`}
                      </button>
                      <IconButton
                        icon='lucide:x'
                        size='sm'
                        tooltip={t`Remove this form`}
                        variant='subtle'
                        onClick={() =>
                          update({
                            forms: multiForm.forms.filter(
                              (f) => f.formId !== item.formId,
                            ),
                          })
                        }
                      />
                    </div>
                  </SortableItem>
                ))}
              </div>
            </SortableContainer>

            <InputSelect
              disabled={!mainForm}
              options={addOptions}
              value={null}
              searchable
              placeholder={
                mainForm ? t`Add a sub form` : t`Select the main form first`
              }
              onChange={(o) => {
                if (!o || !mainForm) return
                update({
                  forms: [
                    ...multiForm.forms,
                    { formId: String(o.id), required: false },
                  ],
                })
              }}
            />
            {error ? (
              <p className='text-12 text-red-11'>{error}</p>
            ) : (
              <p className='text-12 text-gray-10'>
                {t`Only forms with Form Type Sub Form are listed. Required: every requester fills it. Optional: the requester picks it only if it applies.`}
              </p>
            )}
          </div>

          {showPickSettings && (
            <div className='animate-in fade-in flex flex-col gap-3 duration-200'>
              <InputNumber
                allowDecimal={false}
                error={pickError ?? undefined}
                label={t`Most forms the requester can pick`}
                max={optionalCount}
                min={1}
                placeholder={String(optionalCount)}
                value={multiForm.maxPick ?? ''}
                description={
                  pickError
                    ? undefined
                    : t`1 = pick one form; higher = tick up to that many. Leave empty to allow all ${optionalCount}.`
                }
                onChange={(v) =>
                  setMultiForm(
                    withMaxPick(
                      multiForm,
                      v === '' || v === null ? null : Math.trunc(Number(v)),
                    ),
                  )
                }
              />

              <Input
                description={t`Shown above the form cards when someone starts a new request.`}
                label={t`Question shown to the requester`}
                placeholder={DEFAULT_MULTI_FORM_QUESTION}
                value={multiForm.question}
                onChange={(v) => update({ question: v })}
              />
            </div>
          )}
        </div>
      )}
    </div>
  )
}

export default MultiFormSettingsSection
