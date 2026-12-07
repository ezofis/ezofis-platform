import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import type { Option } from '@/types/option'
import { requestApi } from '@/api/requests/requests'
import InputCheckbox from '@/components/base/inputs/InputCheckbox'
import InputSegmentedControl from '@/components/base/inputs/InputSegmentedControl'
import {
  getStageHiddenFieldIds,
  getStageReadOnlyFieldIds,
} from '@/pages/requests/utils/stageFormAccess'
import cn from '@/utils/cn'
import { generateId } from '../../../utils/generateId'
import {
  sameFormId,
  STAGE_FIELD_SETTING_KEYS,
  stageFieldSettingsFor,
} from '../../../utils/multiForm'
import { formFieldPanelOptions, type PanelOption } from './securityPanels'

type FieldAccess = 'EDIT' | 'HIDE' | 'VIEW'

interface Props {
  firstFormFieldOptions: Option[]
  firstFormPanelOptions: PanelOption[]
  formId: string
  isFirstForm: boolean
  stageData: Record<string, any>
  /** The form is View only at this stage: its fields can be hidden or viewed, not edited. */
  viewOnly: boolean
  updateStageData: (key: string, value: any) => void
}

/**
 * Multi-form stage → a form's card → Field settings: one row per field with Hide / View / Edit
 * and Required. Saved in the stage's usual field settings (Visible / Editable / Mandatory fields,
 * as rules for everyone at this stage), so the request page applies them as before.
 */
export default function FormFieldAccessTable({
  firstFormFieldOptions,
  firstFormPanelOptions,
  formId,
  isFirstForm,
  stageData,
  updateStageData,
  viewOnly,
}: Props) {
  const { t } = useLingui()
  const { data: otherForm, isLoading } = useQuery({
    enabled: Boolean(formId),
    queryKey: ['stage-security-form-fields', formId],
    queryFn: async () =>
      formFieldPanelOptions(
        (await requestApi.getForm(formId as any))?.formJson,
      ),
  })
  // Every form loads its own fields; the stage panel's first-form list is the fallback.
  const fields: Option[] = otherForm?.fields.length
    ? otherForm.fields
    : isFirstForm
      ? firstFormFieldOptions
      : []
  const panels: PanelOption[] = otherForm?.fields.length
    ? otherForm.panels
    : isFirstForm
      ? firstFormPanelOptions
      : []
  const settings = isFirstForm
    ? stageData
    : stageFieldSettingsFor(stageData, formId, false)

  const ids = fields.map((f) => String(f.id))
  // Rules for everyone at this stage (no user): read with an empty user id.
  const hidden = getStageHiddenFieldIds(settings, ids, '') ?? new Set()
  const readOnly = getStageReadOnlyFieldIds(settings, ids, '') ?? new Set()
  const accessOf = (id: string): FieldAccess =>
    hidden.has(id) ? 'HIDE' : viewOnly || readOnly.has(id) ? 'VIEW' : 'EDIT'
  const required = new Set<string>(
    Array.isArray(settings.mandatoryFields)
      ? settings.mandatoryFields.map((id: unknown) => String(id))
      : [],
  )

  const write = (patch: Record<string, unknown>) => {
    if (isFirstForm) {
      Object.entries(patch).forEach(([key, value]) =>
        updateStageData(key, value),
      )
      return
    }
    const all = { ...(stageData.formFieldAccess || {}) }
    const key = Object.keys(all).find((k) => sameFormId(k, formId)) ?? formId
    const current = Object.fromEntries(
      STAGE_FIELD_SETTING_KEYS.filter((k) => all[key]?.[k] !== undefined).map(
        (k) => [k, all[key][k]],
      ),
    )
    all[key] = { ...current, ...patch }
    updateStageData('formFieldAccess', all)
  }

  const save = (
    accessById: Record<string, FieldAccess>,
    requiredIds: Set<string>,
  ) => {
    const hideIds = ids.filter((id) => accessById[id] === 'HIDE')
    const editIds = ids.filter((id) => accessById[id] === 'EDIT')
    write({
      formEditAccess:
        editIds.length === ids.length
          ? 'ALL'
          : editIds.length === 0
            ? 'NONE'
            : 'CUSTOM',
      formEditControls:
        editIds.length > 0 && editIds.length < ids.length
          ? [{ formFields: editIds, id: generateId(), userId: '' }]
          : [],
      formSecureControls:
        hideIds.length > 0
          ? [
              {
                formFields: hideIds,
                id: generateId(),
                userId: '',
                visibilityMode: 'HIDE',
              },
            ]
          : [],
      formVisibilityAccess: hideIds.length > 0 ? 'CUSTOM' : 'ALL',
      // Only fields this stage can edit can be required here.
      mandatoryFields: ids.filter(
        (id) => requiredIds.has(id) && accessById[id] === 'EDIT',
      ),
    })
  }

  const currentAccess = () =>
    Object.fromEntries(ids.map((id) => [id, accessOf(id)])) as Record<
      string,
      FieldAccess
    >

  const setAccess = (fieldIds: string[], access: FieldAccess) => {
    const next = currentAccess()
    fieldIds.forEach((id) => (next[id] = access))
    save(next, required)
  }

  const setRequired = (id: string, value: boolean) => {
    const next = new Set(required)
    if (value) next.add(id)
    else next.delete(id)
    save(currentAccess(), next)
  }

  const accessOptions = [
    { id: 'HIDE', name: t`Hide` },
    { id: 'VIEW', name: t`View` },
    ...(viewOnly ? [] : [{ id: 'EDIT', name: t`Edit` }]),
  ]
  const nameOf = (id: string) =>
    String(fields.find((f) => String(f.id) === id)?.name ?? id)

  if (isLoading && fields.length === 0)
    return (
      <p className='px-1 py-3 text-12 text-gray-10'>{t`Loading fields…`}</p>
    )
  if (ids.length === 0)
    return (
      <p className='px-1 py-3 text-12 text-gray-10'>{t`This form has no fields.`}</p>
    )

  // Panels group the rows; fields outside any panel go last.
  const grouped = [
    ...panels.map((p) => ({ fieldIds: p.fieldIds, id: p.id, name: p.name })),
  ]
  const inPanels = new Set(panels.flatMap((p) => p.fieldIds))
  const loose = ids.filter((id) => !inPanels.has(id))
  if (loose.length > 0)
    grouped.push({ fieldIds: loose, id: '__loose__', name: t`Other fields` })
  const rowCount = ids.length + (grouped.length > 1 ? grouped.length : 0)

  return (
    <div className='flex flex-col gap-2'>
      <div className='overflow-hidden rounded-lg border border-gray-3 bg-surface'>
        <div className='grid grid-cols-[minmax(0,1fr)_minmax(0,11rem)_4.5rem] items-center gap-3 border-b border-gray-3 bg-gray-1 px-3 py-2 text-11 font-semibold tracking-wide text-gray-10 uppercase'>
          <span>{t`Field`}</span>
          <span>{t`Access`}</span>
          <span className='text-center'>{t`Required`}</span>
        </div>
        {/* Past 3 rows the list scrolls inside, so long forms keep the panel short. */}
        <div
          className={cn(
            rowCount > 3 &&
              'max-h-[12.5rem] overflow-y-auto overscroll-contain',
          )}
        >
          {grouped.map((group) => {
            const groupAccess = group.fieldIds.map(accessOf)
            const same = groupAccess.every((a) => a === groupAccess[0])
            return (
              <div
                className='border-b border-gray-3 last:border-b-0'
                key={group.id}
              >
                {grouped.length > 1 && (
                  <div className='grid grid-cols-[minmax(0,1fr)_minmax(0,11rem)_4.5rem] items-center gap-3 bg-gray-1/60 px-3 py-2'>
                    <span className='truncate text-12 font-semibold text-gray-12'>
                      {group.name}
                    </span>
                    <InputSegmentedControl
                      options={accessOptions}
                      value={
                        (same
                          ? accessOptions.find((o) => o.id === groupAccess[0])
                          : undefined) ?? { id: '', name: '' }
                      }
                      onChange={(o) =>
                        setAccess(group.fieldIds, o.id as FieldAccess)
                      }
                    />
                    <span className='text-center text-11 text-gray-9'>
                      {t`Whole section`}
                    </span>
                  </div>
                )}
                {group.fieldIds.map((id) => {
                  const access = accessOf(id)
                  return (
                    <div
                      className='grid grid-cols-[minmax(0,1fr)_minmax(0,11rem)_4.5rem] items-center gap-3 px-3 py-2 transition-colors hover:bg-gray-1'
                      key={id}
                    >
                      <span
                        className={
                          access === 'HIDE'
                            ? 'truncate text-13 text-gray-9 line-through'
                            : 'truncate text-13 text-gray-12'
                        }
                      >
                        {nameOf(id)}
                      </span>
                      <InputSegmentedControl
                        options={accessOptions}
                        value={
                          accessOptions.find((o) => o.id === access) ??
                          accessOptions[1]
                        }
                        onChange={(o) => setAccess([id], o.id as FieldAccess)}
                      />
                      <div className='flex justify-center'>
                        <InputCheckbox
                          checked={access === 'EDIT' && required.has(id)}
                          disabled={access !== 'EDIT'}
                          onChange={(checked) =>
                            setRequired(id, Boolean(checked))
                          }
                        />
                      </div>
                    </div>
                  )
                })}
              </div>
            )
          })}
        </div>
      </div>
      {viewOnly && (
        <p className='px-1 text-11 leading-snug text-gray-9'>
          {t`This form is View only here, so its fields can be viewed or hidden. Set Access to Edit to let this stage change them.`}
        </p>
      )}
    </div>
  )
}
