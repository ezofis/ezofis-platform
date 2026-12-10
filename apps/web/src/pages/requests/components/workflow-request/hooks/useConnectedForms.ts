import { useEffect, useMemo, useState } from 'react'
import type { StartWorkflowJsonPayload } from '@/api/v6/workflows'
import formApi from '@/api/form/form'
import { applyCalculatedFields } from '@/pages/form-builder/helpers/formula'
import {
  effectiveMaxPick,
  formsToFill,
  type MultiFormSettings,
  optionalForms,
  parseMultiFormSettings,
  requesterPicksForms,
  sameFormId,
} from '@/pages/workflows/utils/multiForm'
import { buildStartWorkflowPayload } from '../utils/buildStartWorkflowPayload'
import {
  buildInitialFormModel,
  ensureNormalizedRuntimeFormJson,
  getDependentChildFieldIds,
  getMissingMandatoryFieldsList,
  hydrateFormModel,
  type MissingMandatoryField,
} from '../utils/fieldRendering'
import { type FormRuntimeLayout, resolveFormLayout } from '../utils/formLayout'

/** A connected form, other than the workflow's first one, filled on a new request. */
export interface ConnectedForm {
  formId: string
  layout: FormRuntimeLayout
  model: Record<string, any>
  name: string
  panels: any[]
  rules: any[]
}

export type ConnectedFormsCheck =
  | { formId: string; kind: 'missing'; missing: MissingMandatoryField[] }
  | { kind: 'ok' }
  | { kind: 'pick'; max: null | number; none: boolean; single: boolean }

const readWorkflowJson = (workflow: any) => {
  const raw = workflow?.workflowJson ?? workflow?.flowJson
  if (typeof raw !== 'string') return raw || null
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

/**
 * Multi-form workflows on a new request: which optional forms the requester picked, the extra
 * forms' definitions and values, and the checks and payload for the start call. The workflow's
 * first form stays in `useWorkflowForm`; this hook holds the rest. One-form workflows get
 * `enabled: false` and nothing is loaded.
 */
export const useConnectedForms = (workflow: any) => {
  const settings: MultiFormSettings = useMemo(
    () =>
      parseMultiFormSettings(
        readWorkflowJson(workflow)?.settings?.general?.multiForm,
      ),
    [workflow],
  )
  const enabled = settings.enabled && settings.forms.length > 1
  const firstFormId = enabled ? settings.forms[0].formId : ''

  const [names, setNames] = useState<Record<string, string>>({})
  const [descriptions, setDescriptions] = useState<Record<string, string>>({})
  const [extraForms, setExtraForms] = useState<ConnectedForm[]>([])
  const [isLoading, setIsLoading] = useState(enabled)
  const [loadError, setLoadError] = useState('')
  const [picked, setPicked] = useState<string[]>([])

  useEffect(() => {
    if (!enabled) {
      setExtraForms([])
      setIsLoading(false)
      return
    }
    let cancelled = false
    setIsLoading(true)
    setLoadError('')
    Promise.all(
      settings.forms.map((f) => formApi.getFormDataById(String(f.formId))),
    ).then((results) => {
      if (cancelled) return
      const nextNames: Record<string, string> = {}
      const nextDescriptions: Record<string, string> = {}
      const loaded: ConnectedForm[] = []
      let failed = false
      results.forEach(({ data, error }, index) => {
        const formId = settings.forms[index].formId
        nextNames[formId] = String(data?.name || data?.formName || '')
        nextDescriptions[formId] = String(data?.description || '').trim()
        if (index === 0) return
        if (error || !data) {
          failed = true
          return
        }
        const raw = data?._json ?? data?.formJson ?? data
        const normalized = ensureNormalizedRuntimeFormJson(raw)
        loaded.push({
          formId,
          layout: resolveFormLayout(raw),
          model: hydrateFormModel(normalized.panels, null, {
            formRules: normalized.rules,
            initialDefaults: buildInitialFormModel(normalized.panels),
          }),
          name: nextNames[formId],
          panels: normalized.panels || [],
          rules: normalized.rules || [],
        })
      })
      setNames(nextNames)
      setDescriptions(nextDescriptions)
      setExtraForms(loaded)
      setLoadError(failed ? 'LOAD_FAILED' : '')
      setIsLoading(false)
    })
    return () => {
      cancelled = true
    }
  }, [enabled, settings.forms])

  const fillIds = useMemo(
    () => (enabled ? formsToFill(settings, picked).map((f) => f.formId) : []),
    [enabled, settings, picked],
  )
  const isFilled = (formId: string) =>
    fillIds.some((id) => sameFormId(id, formId))

  const togglePick = (formId: string) => {
    if (settings.forms.find((f) => sameFormId(f.formId, formId))?.required)
      return
    if (settings.pickMode === 'SINGLE') {
      setPicked([formId])
      return
    }
    setPicked((list) =>
      list.some((id) => sameFormId(id, formId))
        ? list.filter((id) => !sameFormId(id, formId))
        : [...list, formId],
    )
  }

  const setFieldValue = (formId: string, fieldId: string, value: any) =>
    setExtraForms((list) =>
      list.map((form) => {
        if (!sameFormId(form.formId, formId)) return form
        const next = { ...form.model, [fieldId]: value }
        for (const childId of getDependentChildFieldIds(fieldId, form.panels))
          delete next[childId]
        return {
          ...form,
          model: applyCalculatedFields(form.panels, next, form.rules),
        }
      }),
    )

  /** Pick rules first, then each picked extra form's required fields, in tab order. */
  const check = (): ConnectedFormsCheck => {
    if (!enabled) return { kind: 'ok' }
    if (requesterPicksForms(settings)) {
      const pickedCount = optionalForms(settings).filter((f) =>
        picked.some((id) => sameFormId(id, f.formId)),
      ).length
      const max = effectiveMaxPick(settings)
      if (pickedCount === 0 || (max !== null && pickedCount > max))
        return {
          kind: 'pick',
          max,
          none: pickedCount === 0,
          single: settings.pickMode === 'SINGLE',
        }
    }
    for (const form of extraForms) {
      if (!isFilled(form.formId)) continue
      const missing = getMissingMandatoryFieldsList(
        [],
        form.panels,
        form.model,
        {
          formRules: form.rules,
        },
      )
      if (missing.length > 0)
        return { formId: form.formId, kind: 'missing', missing }
    }
    return { kind: 'ok' }
  }

  /** Every connected form for the start call; the first form's values are added by `submit`. */
  const startForms = (): NonNullable<StartWorkflowJsonPayload['forms']> =>
    settings.forms.map((f, index) => {
      const filled = isFilled(f.formId)
      if (!filled) return { filled: false, formId: f.formId }
      if (index === 0) return { filled: true, formId: f.formId }
      const form = extraForms.find((x) => sameFormId(x.formId, f.formId))
      return {
        filled: true,
        formData: form
          ? buildStartWorkflowPayload(form.panels, form.model).formData
          : {},
        formId: f.formId,
      }
    })

  return {
    check,
    descriptions,
    enabled,
    extraForms,
    fillIds,
    firstFormFilled: enabled ? isFilled(firstFormId) : true,
    firstFormId,
    isFilled,
    isLoading,
    loadError,
    names,
    picked,
    startForms,
    togglePick,
    setFieldValue,
    settings,
  }
}

export type ConnectedFormsState = ReturnType<typeof useConnectedForms>
