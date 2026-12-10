import { useQuery } from '@tanstack/react-query'
import { useEffect, useMemo, useRef } from 'react'
import {
  buildMasterConditions,
  fetchMasterFormColumnOptions,
  getMasterFormInfo,
  getParentMasterColumn,
  normalizeStoredMultiSelectValue,
  pruneStaleSelectValue,
  selectOptionStoredValue,
} from '../utils/fieldRendering'

interface Props {
  allFields: any[]
  field: any
  formModel: Record<string, any>
  value: any
  readOnly?: boolean
  onChange: (value: any) => void
}

/**
 * Renders nothing. A hidden Single / Multi Select that takes its options from
 * a master table filtered by another field (e.g. Verifier by Plant) never
 * renders, so the visible field's "one option → pick it" never runs. This
 * mounts that same rule for the hidden field: once the parent field is set
 * and the master gives exactly one option, it is picked; when the parent
 * changes, a pick that is no longer offered is cleared.
 */
const HiddenMasterSelectSync = ({
  allFields,
  field,
  formModel,
  readOnly,
  value,
  onChange,
}: Props) => {
  const info = getMasterFormInfo(field)
  const isMulti = field?.type === 'MULTI_SELECT'

  const parentId = String(info.masterFormParentColumn || '').trim()
  const parentField = useMemo(() => {
    if (!parentId) return null
    const target = parentId.toLowerCase()
    return allFields.find(
      (f: any) =>
        f.id === parentId ||
        f.settings?.specific?.masterFormColumn === parentId ||
        (f.label && f.label.trim().toLowerCase() === target),
    )
  }, [allFields, parentId])

  const parentValue = parentField
    ? formModel?.[parentField.id]
    : parentId
      ? formModel?.[parentId]
      : undefined
  const parentMasterColumn = parentField
    ? getParentMasterColumn(field, parentField)
    : parentId

  const conditions = buildMasterConditions(field, formModel, allFields)
  const conditionsKey = JSON.stringify(conditions)
  const depValues = [parentValue, ...conditions.map((c) => c.value)].filter(
    (v) => v !== undefined && v !== null && v !== '',
  )
  // Only a select that follows another field is filled here; an unfiltered
  // hidden list has nothing to pick from.
  const active = info.enabled && depValues.length > 0 && !readOnly

  const { data: options = [], isFetching } = useQuery({
    enabled: active,
    queryKey: [
      'masterFormColumnOptions',
      info.masterFormId,
      info.masterFormColumn,
      parentValue,
      parentMasterColumn,
      info.showAllData,
      conditionsKey,
    ],
    queryFn: () =>
      fetchMasterFormColumnOptions(
        info.masterFormId,
        info.masterFormColumn,
        parentValue,
        parentMasterColumn,
        info.showAllData,
        conditions,
      ),
  })

  // Parent changed after load: clear a pick the new options no longer offer.
  const depKey = JSON.stringify([parentValue ?? '', conditionsKey])
  const prevDepKey = useRef(depKey)
  const depChanged = useRef(false)
  useEffect(() => {
    if (prevDepKey.current === depKey) return
    prevDepKey.current = depKey
    depChanged.current = true
  }, [depKey])

  useEffect(() => {
    if (!active || isFetching) return
    if (depChanged.current) {
      depChanged.current = false
      const next = pruneStaleSelectValue(value, options, isMulti)
      if (next !== undefined) {
        onChange(next)
        return
      }
    }
    if (options.length !== 1) return
    const only = selectOptionStoredValue(options[0], options)
    if (isMulti) {
      if (normalizeStoredMultiSelectValue(value).length === 0) onChange([only])
    } else if (value === undefined || value === null || value === '') {
      onChange(only)
    }
  }, [active, isFetching, options, value, isMulti, onChange])

  return null
}

export default HiddenMasterSelectSync
