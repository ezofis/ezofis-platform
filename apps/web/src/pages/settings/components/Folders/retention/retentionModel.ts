import type { MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import type {
  RetentionAction,
  RetentionCondition,
  RetentionConditionField,
  RetentionDurationUnit,
  RetentionOutcome,
  RetentionPolicy,
  RetentionPolicyInput,
  RetentionTriggerSource,
} from '@/api/v6/folder/retention'

/** Labels are message descriptors so they follow the user's language (read them with `i18n._()`). */
export interface RetentionActionMeta {
  color: 'gray' | 'orange' | 'primary' | 'red'
  description: MessageDescriptor
  icon: string
  id: RetentionAction
  name: MessageDescriptor
}

export const ACTION_OPTIONS: RetentionActionMeta[] = [
  {
    color: 'gray',
    description: msg`Leave matched documents exactly as they are. Rules below this one will not touch them.`,
    icon: 'tabler:shield-check',
    id: 'no_action',
    name: msg`No Action`,
  },
  {
    color: 'primary',
    description: msg`Archive matched documents. They stay where they are but no longer show in the folder or in search, and can be brought back from the archive.`,
    icon: 'tabler:eye-off',
    id: 'archive',
    name: msg`Archive`,
  },
  {
    color: 'orange',
    description: msg`Move matched documents to the bin. They are kept for 30 days and can be restored.`,
    icon: 'tabler:trash-x',
    id: 'soft_delete',
    name: msg`Soft Delete`,
  },
  {
    color: 'red',
    description: msg`Remove the document and its file for good. Always needs an admin's approval first.`,
    icon: 'tabler:trash',
    id: 'permanent_delete',
    name: msg`Permanent Delete`,
  },
]

export const actionMeta = (action: '' | RetentionAction) =>
  ACTION_OPTIONS.find((a) => a.id === action) || ACTION_OPTIONS[1]

export const DURATION_UNIT_OPTIONS: {
  id: RetentionDurationUnit
  name: MessageDescriptor
}[] = [
  { id: 'days', name: msg`days` },
  { id: 'months', name: msg`months` },
  { id: 'years', name: msg`years` },
]

export const OPERATOR_OPTIONS: { id: string; name: MessageDescriptor }[] = [
  { id: 'equals', name: msg`Equals` },
  { id: 'not_equals', name: msg`Is Not` },
  { id: 'contains', name: msg`Contains` },
  { id: 'greater_than', name: msg`Greater Than` },
  { id: 'less_than', name: msg`Less Than` },
]

export const OUTCOME_LABELS: Record<RetentionOutcome, MessageDescriptor> = {
  held: msg`Skipped: legal hold`,
  needs_approval: msg`Goes to approval`,
  no_action: msg`Left alone (No Action)`,
  would_apply: msg`Applies directly`,
}

const SYSTEM_TRIGGER_LABELS: Record<string, MessageDescriptor> = {
  'system:last_activity': msg`Last activity date`,
  'system:uploaded': msg`Upload date`,
}

/** Label for a system trigger date (upload, last activity), translated by the caller with `i18n._()`. */
export const systemLabel = (key: string): MessageDescriptor =>
  SYSTEM_TRIGGER_LABELS[key] ?? SYSTEM_TRIGGER_LABELS['system:last_activity']

export const UPLOADED_SOURCE = 'system:uploaded'
export const LAST_ACTIVITY_SOURCE = 'system:last_activity'
export const STATUS_FIELD = 'system:status'
export const OWNER_FIELD = 'system:owner'

/** A policy being edited in the wizard: the saved fields plus the id when editing. */
export interface RetentionDraft extends Omit<RetentionPolicyInput, 'action'> {
  action: '' | RetentionAction
  id: null | string
}

export const emptyDraft = (): RetentionDraft => ({
  action: '',
  aiGenerated: false,
  conditions: [],
  description: '',
  durationUnit: 'days',
  durationValue: 180,
  id: null,
  isEnabled: true,
  matchType: 'all',
  name: '',
  notifyOwner: false,
  requireApproval: true,
  triggerSource: '',
})

export const draftFromPolicy = (p: RetentionPolicy): RetentionDraft => ({
  action: p.action,
  aiGenerated: p.aiGenerated,
  conditions: p.conditions.map((c) => ({ ...c })),
  description: p.description ?? '',
  durationUnit: p.durationUnit,
  durationValue: p.durationValue,
  id: p.id,
  isEnabled: p.isEnabled,
  matchType: p.matchType,
  name: p.name,
  notifyOwner: p.notifyOwner,
  requireApproval: p.requireApproval,
  triggerSource: p.triggerSource,
})

/** The request body for save and preview, or null while the draft is not complete enough. */
export const draftToInput = (
  d: RetentionDraft,
): null | RetentionPolicyInput => {
  if (!d.action || !d.triggerSource || !d.name.trim() || d.durationValue < 1)
    return null
  return {
    action: d.action,
    aiGenerated: d.aiGenerated,
    conditions: d.conditions.filter((c) => c.field && c.value.trim()),
    description: d.description?.trim() || null,
    durationUnit: d.durationUnit,
    durationValue: d.durationValue,
    isEnabled: d.isEnabled,
    matchType: d.matchType,
    name: d.name.trim(),
    notifyOwner: d.action === 'no_action' ? false : d.notifyOwner,
    requireApproval:
      d.action === 'permanent_delete'
        ? true
        : d.action === 'no_action'
          ? false
          : d.requireApproval,
    triggerSource: d.triggerSource,
  }
}

/** Whole days, as the server counts them: a month is 30 days, a year 365. */
export const thresholdDays = (value: number, unit: RetentionDurationUnit) =>
  unit === 'days' ? value : unit === 'months' ? value * 30 : value * 365

export const triggerLabel = (
  key: string,
  sources: RetentionTriggerSource[] | undefined,
) => sources?.find((s) => s.key === key)?.label ?? ''

export const conditionFieldLabel = (
  key: string,
  fields: RetentionConditionField[] | undefined,
) => fields?.find((f) => f.key === key)?.label ?? ''

export const emptyCondition = (
  field: RetentionConditionField,
): RetentionCondition => ({
  field: field.key,
  op: field.operators[0] ?? 'equals',
  value: '',
})

/**
 * "Suggest from field names" (no AI): picks the folder's expiry/due date field, else the last activity
 * date, with the same starting ages the old mock used.
 */
export const suggestRule = (
  action: RetentionAction,
  sources: RetentionTriggerSource[],
): Pick<RetentionDraft, 'durationUnit' | 'durationValue' | 'triggerSource'> => {
  const triggerSource =
    sources.find((s) => s.suggestedRole === 'expiry')?.key ??
    LAST_ACTIVITY_SOURCE
  const durationValue =
    action === 'permanent_delete' ? 365 : action === 'soft_delete' ? 90 : 180
  return { durationUnit: 'days', durationValue, triggerSource }
}
