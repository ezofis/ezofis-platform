import { t as staticT } from '@lingui/macro'
import { useLingui } from '@lingui/react/macro'
import { AnimatePresence } from 'motion/react'
import { useMemo, useState } from 'react'
import type {
  RetentionAction,
  RetentionCondition,
  RetentionMatchType,
  RetentionPolicy,
  RetentionPolicyInput,
} from '@/api/v6/folder/retention'
import Accordion from '@/components/base/accordion/Accordion'
import AccordionItem from '@/components/base/accordion/AccordionItem'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import Divider from '@/components/base/Divider'
import Icon from '@/components/base/icon/Icon'
import InfoCard from '@/components/base/InfoCard'
import InputNumber from '@/components/base/inputs/InputNumber'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputSwitch from '@/components/base/inputs/InputSwitch'
import InputText from '@/components/base/inputs/InputText'
import InputTextarea from '@/components/base/inputs/InputTextarea'
import Stepper from '@/components/base/Stepper'
import showToast from '@/components/base/toast/showToast'
import Tooltip from '@/components/base/Tooltip'
import AiBrandIcon from '@/components/common/AiBrandIcon'
import AiDisclaimer from '@/components/common/AiDisclaimer'
import {
  AnimateFadeIn,
  AnimateScale,
  AnimateSlideUp,
} from '@/components/common/animations'
import { RETENTION_POLICY_GUIDES } from '@/constants/pageGuides'
import { getFileIcon } from '@/pages/requests/components/request/components/sections/attachment/Attachments'
import cn from '@/utils/cn'
import ConditionValueInput from './retention/ConditionValueInput'
import {
  useRetentionAiDraft,
  useRetentionPreview,
  useRetentionSources,
} from './retention/queries'
import {
  ACTION_OPTIONS,
  actionMeta,
  conditionFieldLabel,
  draftFromPolicy,
  draftToInput,
  DURATION_UNIT_OPTIONS,
  emptyCondition,
  emptyDraft,
  OPERATOR_OPTIONS,
  OUTCOME_LABELS,
  type RetentionDraft,
  suggestRule,
  systemLabel,
  thresholdDays,
  triggerLabel,
} from './retention/retentionModel'

type Step = 0 | 1 | 2

const STEPPER_ITEMS = [
  {
    description: staticT`Name and describe this policy`,
    icon: 'tabler:file-text',
    id: 0,
    label: staticT`Policy Details`,
  },
  {
    description: staticT`Choose the trigger, action and conditions`,
    icon: 'tabler:clock-hour-4',
    id: 1,
    label: staticT`Define Rule`,
  },
  {
    description: staticT`Confirm and activate the policy`,
    icon: 'tabler:check',
    id: 2,
    label: staticT`Review & Apply`,
  },
]

export default function FolderRetentionPolicyWizard({
  folderName,
  initialPolicy = null,
  isSaving = false,
  repositoryId,
  onClose,
  onSave,
}: {
  folderName: string
  initialPolicy?: null | RetentionPolicy
  isSaving?: boolean
  repositoryId: string
  onClose: () => void
  onSave: (input: RetentionPolicyInput, policyId: null | string) => void
}) {
  const { i18n, t } = useLingui()
  const [step, setStep] = useState<Step>(0)
  const [draft, setDraft] = useState<RetentionDraft>(() =>
    initialPolicy ? draftFromPolicy(initialPolicy) : emptyDraft(),
  )
  const isEditing = Boolean(draft.id)

  const sourcesQuery = useRetentionSources(repositoryId)
  const triggerSources = sourcesQuery.data?.triggerSources ?? []
  const conditionFields = sourcesQuery.data?.conditionFields ?? []

  const input = useMemo(() => draftToInput(draft), [draft])
  const previewQuery = useRetentionPreview(repositoryId, {
    draft: input,
    enabled: step === 2 && Boolean(input),
    policyId: draft.id,
  })

  const update = (patch: Partial<RetentionDraft>) =>
    setDraft((prev) => ({ ...prev, ...patch }))

  const updateCondition = (idx: number, patch: Partial<RetentionCondition>) =>
    setDraft((prev) => ({
      ...prev,
      conditions: prev.conditions.map((c, i) =>
        i === idx ? { ...c, ...patch } : c,
      ),
    }))

  const addCondition = () => {
    const first = conditionFields[0]
    if (!first) return
    setDraft((prev) => ({
      ...prev,
      conditions: [...prev.conditions, emptyCondition(first)],
    }))
  }

  const removeCondition = (idx: number) =>
    setDraft((prev) => ({
      ...prev,
      conditions: prev.conditions.filter((_, i) => i !== idx),
    }))

  const chooseAction = (action: RetentionAction) => {
    // A new policy gets a sensible starting trigger; an edited one keeps its own.
    if (!draft.triggerSource && triggerSources.length)
      update({ action, ...suggestRule(action, triggerSources) })
    else update({ action })
  }

  const aiDraft = useRetentionAiDraft(repositoryId)
  const [aiNote, setAiNote] = useState<null | {
    matchCount: number
    question: null | string
    reason: string
  }>(null)

  /** Falls back to the plain field-name rule when the AI is off or cannot answer. */
  const suggestLocally = (message: string) => {
    if (!draft.action) return
    update(suggestRule(draft.action, triggerSources))
    setAiNote(null)
    showToast({ message, variant: 'info' })
  }

  const applySuggestion = () => {
    if (!draft.action) return
    aiDraft.mutate(
      {
        action: draft.action,
        folderName,
        locale: i18n.locale,
        mode: 'suggest',
      },
      {
        onError: () =>
          suggestLocally(
            t`AI suggestions are not available right now, so a trigger was picked from the date field names. Review it before activating.`,
          ),
        onSuccess: (result) => {
          const best = result.drafts[0]
          if (!best) {
            suggestLocally(
              result.warnings[0] ||
                t`The AI had no suggestion for this folder, so a trigger was picked from the date field names.`,
            )
            return
          }
          const p = best.policy
          setDraft((prev) => ({
            ...prev,
            aiGenerated: true,
            conditions: p.conditions,
            // Keep what the admin already typed on the first step.
            description: prev.description?.trim()
              ? prev.description
              : p.description,
            durationUnit: p.durationUnit,
            durationValue: p.durationValue,
            matchType: p.matchType,
            name: prev.name.trim() ? prev.name : p.name,
            notifyOwner: p.notifyOwner,
            requireApproval: p.requireApproval,
            triggerSource: p.triggerSource,
          }))
          setAiNote({
            matchCount: best.matchCount,
            question: result.question,
            reason: best.reason,
          })
        },
      },
    )
  }

  const goToStep = (next: Step) => {
    if (next > step && step === 0 && !draft.name.trim()) {
      showToast({ message: t`Please enter a policy name.`, variant: 'info' })
      return
    }
    if (next > step && step === 1 && (!draft.action || !draft.triggerSource)) {
      showToast({
        message: t`Please choose an action and the date that starts the retention period.`,
        variant: 'info',
      })
      return
    }
    setStep(next)
  }

  const savePolicy = () => {
    if (!input) {
      showToast({
        message: t`Please complete the policy name, action and trigger.`,
        variant: 'info',
      })
      return
    }
    onSave(input, draft.id)
  }

  const fieldOf = (key: string) => conditionFields.find((f) => f.key === key)
  const operatorOptions = (key: string) => {
    const allowed = fieldOf(key)?.operators ?? []
    return OPERATOR_OPTIONS.filter((o) => allowed.includes(o.id)).map((o) => ({
      id: o.id,
      name: i18n._(o.name),
    }))
  }

  const conditionValueInput = (cond: RetentionCondition, idx: number) => {
    const field = fieldOf(cond.field)
    // Owner is a user id (not a stored text value), so it stays a plain box.
    if (field?.key === 'system:owner')
      return (
        <InputText
          className='w-48'
          placeholder={t`User id`}
          value={cond.value}
          onChange={(v) => updateCondition(idx, { value: v })}
        />
      )
    // Everything else: type-ahead over the values already in this folder; any typed value can be used.
    return (
      <ConditionValueInput
        className='w-48'
        field={cond.field}
        placeholder={field?.dataType === 'date' ? t`yyyy-mm-dd` : undefined}
        repositoryId={repositoryId}
        value={cond.value}
        onChange={(v) => updateCondition(idx, { value: v })}
      />
    )
  }

  const selectedAction = draft.action ? actionMeta(draft.action) : null
  const isNoAction = draft.action === 'no_action'
  const days = thresholdDays(draft.durationValue, draft.durationUnit)
  const trigger = draft.triggerSource.startsWith('system:')
    ? i18n._(systemLabel(draft.triggerSource))
    : triggerLabel(draft.triggerSource, triggerSources)
  const usableConditions = draft.conditions.filter((c) => c.value.trim())
  const { durationUnit, durationValue } = draft
  const total = previewQuery.data?.total ?? 0
  const moreCount = total - 8

  const daysOld = (ageDays: number) => t`${ageDays} days old`
  const matchText = (count: number) =>
    t`Matches ${count} document(s) in this folder today. Check every field below before saving.`

  const operatorName = (op: string) => {
    const option = OPERATOR_OPTIONS.find((o) => o.id === op)
    return (option ? i18n._(option.name) : op).toLowerCase()
  }

  const summary = () => {
    if (!selectedAction) return ''
    const conditionText = usableConditions
      .map(
        (c) =>
          `${conditionFieldLabel(c.field, conditionFields)} ${operatorName(c.op)} "${c.value}"`,
      )
      .join(draft.matchType === 'any' ? ` ${t`or`} ` : ` ${t`and`} `)
    const actionName = i18n._(selectedAction.name)
    // The condition belongs to "which documents", so it goes before what happens to them.
    const when = conditionText ? `, ${t`when`} ${conditionText},` : ''
    let sentence = isNoAction
      ? t`Documents in "${folderName}" whose ${trigger} is more than ${durationValue} ${durationUnit} old${when} are left alone. Rules below this one will not touch them.`
      : t`Documents in "${folderName}" whose ${trigger} is more than ${durationValue} ${durationUnit} old (${days} days)${when} get: ${actionName}.`
    if (
      !isNoAction &&
      (draft.requireApproval || draft.action === 'permanent_delete')
    )
      sentence += ` ${t`Each document waits for an admin's approval first.`}`
    if (!isNoAction && draft.notifyOwner)
      sentence += ` ${t`The owner is told afterwards.`}`
    return sentence
  }

  const formattedSteps = STEPPER_ITEMS.map((s) => ({
    ...s,
    clickable: true,
    disabled: false,
  }))

  const matchButton = (
    value: RetentionMatchType,
    label: string,
    tip: string,
  ) => (
    <Tooltip content={tip} position='top'>
      <button
        type='button'
        className={cn(
          'rounded px-2 py-0.5 text-[11px] font-semibold transition',
          draft.matchType === value
            ? 'bg-primary-9 text-white'
            : 'text-gray-11 hover:text-gray-12 active:bg-gray-4',
        )}
        onClick={() => update({ matchType: value })}
      >
        {label}
      </button>
    </Tooltip>
  )

  const renderStepContent = () => (
    <AnimatePresence initial={false} mode='wait'>
      {step === 0 && (
        <AnimateSlideUp delay={0.1} key='retention-step-0'>
          <div className='flex flex-col gap-4'>
            <div>
              <h2 className='text-15 font-semibold text-gray-13'>
                {isEditing ? t`Edit retention policy` : t`Policy Details`}
              </h2>
              <p className='mt-0.5 text-xs text-gray-11'>
                {t`Name this policy and describe what it governs for folder "${folderName}".`}
              </p>
            </div>

            <Divider />

            <div className='space-y-3'>
              <InputText
                label={t`Policy Name *`}
                placeholder={t`e.g. Expired Contracts Retention`}
                value={draft.name}
                onChange={(v) => update({ name: v })}
              />
              <InputTextarea
                label={t`Description`}
                minRows={3}
                placeholder={t`Describe what this retention policy manages and why.`}
                value={draft.description ?? ''}
                onChange={(v) => update({ description: v })}
              />
            </div>
          </div>
        </AnimateSlideUp>
      )}

      {step === 1 && (
        <AnimateScale delay={0.1} key='retention-step-1'>
          <div className='flex flex-col gap-4'>
            <div className='flex items-start justify-between gap-3'>
              <div>
                <h2 className='text-15 font-semibold text-gray-13'>
                  {t`Define Retention Rule`}
                </h2>
                <p className='mt-0.5 text-xs text-gray-11'>
                  {t`Choose what happens, the date that starts the retention period, and any extra conditions.`}
                </p>
              </div>
              {draft.action && triggerSources.length > 0 && (
                <button
                  className='inline-flex shrink-0 items-center gap-1.5 rounded-md border border-primary-4 bg-primary-2 px-2.5 py-1.5 text-[11px] font-semibold text-primary-11 transition hover:bg-primary-3 active:bg-primary-4 disabled:cursor-wait disabled:opacity-70'
                  disabled={aiDraft.isPending}
                  type='button'
                  onClick={applySuggestion}
                >
                  {aiDraft.isPending ? (
                    <Icon
                      className='size-3.5 animate-spin'
                      name='tabler:loader-2'
                    />
                  ) : (
                    <AiBrandIcon className='size-3.5' />
                  )}
                  {aiDraft.isPending
                    ? t`Suggesting...`
                    : t`Suggest from field names`}
                </button>
              )}
            </div>

            {aiNote && (
              <AnimateFadeIn>
                <div className='flex flex-col gap-2 rounded-lg border border-primary-3 bg-primary-1 px-4 py-3'>
                  <div className='flex items-start gap-2'>
                    <AiBrandIcon className='mt-0.5 size-4 shrink-0' />
                    <div className='flex flex-col gap-1 text-xs text-gray-12'>
                      <span>
                        <span className='font-semibold'>{t`Why:`}</span>{' '}
                        {aiNote.reason}
                      </span>
                      <span className='text-gray-10'>
                        {matchText(aiNote.matchCount)}
                      </span>
                      {aiNote.question && (
                        <span className='rounded-md border border-yellow-3 bg-yellow-2 px-2 py-1 text-yellow-11'>
                          {aiNote.question}
                        </span>
                      )}
                    </div>
                    <IconButton
                      ariaLabel={t`Dismiss`}
                      color='gray'
                      icon='lucide:x'
                      size='xs'
                      variant='ghost'
                      onClick={() => setAiNote(null)}
                    />
                  </div>
                  <AiDisclaimer compact />
                </div>
              </AnimateFadeIn>
            )}

            <Divider />

            <div className='space-y-3 rounded-lg border border-[var(--border-default)] bg-surface p-4 shadow-2xs'>
              <div className='text-15 font-semibold text-gray-13'>
                {t`What should happen`}
              </div>
              <InputSelect
                placeholder={t`Select an action...`}
                options={ACTION_OPTIONS.map((a) => ({
                  id: a.id,
                  name: i18n._(a.name),
                }))}
                value={
                  selectedAction
                    ? {
                        id: selectedAction.id,
                        name: i18n._(selectedAction.name),
                      }
                    : null
                }
                onChange={(opt) =>
                  opt && chooseAction(opt.id as RetentionAction)
                }
              />
              {selectedAction && (
                <p className='text-xs leading-relaxed text-gray-11'>
                  {i18n._(selectedAction.description)}
                </p>
              )}
            </div>

            <div className='space-y-3 rounded-lg border border-[var(--border-default)] bg-surface p-4 shadow-2xs'>
              <div className='text-15 font-semibold text-gray-13'>
                {t`Retention trigger`}
              </div>
              <div className='grid grid-cols-1 gap-3 sm:grid-cols-3'>
                <InputSelect
                  label={t`Date`}
                  searchPlaceholder={t`Search dates...`}
                  searchable
                  options={triggerSources.map((s) => ({
                    id: s.key,
                    name:
                      s.kind === 'field' ? s.label : i18n._(systemLabel(s.key)),
                  }))}
                  placeholder={
                    sourcesQuery.isLoading ? t`Loading...` : t`Select a date...`
                  }
                  value={
                    draft.triggerSource
                      ? {
                          id: draft.triggerSource,
                          name:
                            triggerSources.find(
                              (s) => s.key === draft.triggerSource,
                            )?.kind === 'field'
                              ? trigger
                              : i18n._(systemLabel(draft.triggerSource)),
                        }
                      : null
                  }
                  onChange={(opt) =>
                    opt && update({ triggerSource: String(opt.id) })
                  }
                />
                <InputNumber
                  label={t`Older than`}
                  min={1}
                  value={draft.durationValue}
                  onChange={(v) => update({ durationValue: Number(v) || 1 })}
                />
                <InputSelect
                  label={t`Unit`}
                  options={DURATION_UNIT_OPTIONS.map((o) => ({
                    id: o.id,
                    name: i18n._(o.name),
                  }))}
                  value={
                    DURATION_UNIT_OPTIONS.filter(
                      (o) => o.id === draft.durationUnit,
                    ).map((o) => ({ id: o.id, name: i18n._(o.name) }))[0] ??
                    null
                  }
                  onChange={(opt) =>
                    opt &&
                    update({
                      durationUnit: opt.id as RetentionDraft['durationUnit'],
                    })
                  }
                />
              </div>
              {triggerSources.length > 0 &&
                !triggerSources.some((s) => s.kind === 'field') && (
                  <p className='text-xs text-gray-10'>
                    {t`This folder has no date fields, so only the upload date and the last activity date can be used.`}
                  </p>
                )}
              <div className='rounded-md bg-surface-muted px-3 py-2 text-xs leading-relaxed text-gray-11'>
                {t`Counted in whole days: a month is 30 days and a year is 365. "Older than ${days} days" means more than ${days} days, so a document exactly ${days} days old is not due yet.`}
              </div>
            </div>

            <div className='space-y-3 rounded-lg border border-[var(--border-default)] bg-surface p-4 shadow-2xs'>
              <div className='flex items-center justify-between'>
                <div className='text-15 font-semibold text-gray-13'>
                  {t`Additional conditions`}
                </div>
                <div className='flex items-center gap-1.5'>
                  <span className='text-[10px] font-medium text-gray-10'>
                    {t`Match:`}
                  </span>
                  <div className='flex items-center rounded-md bg-gray-3 p-0.5'>
                    {matchButton(
                      'all',
                      t`All`,
                      t`Match ALL conditions (AND logic)`,
                    )}
                    {matchButton(
                      'any',
                      t`Any`,
                      t`Match ANY condition (OR logic)`,
                    )}
                  </div>
                </div>
              </div>

              <div className='space-y-2'>
                {draft.conditions.map((cond, idx) => (
                  <div className='flex flex-wrap items-center gap-2' key={idx}>
                    <span className='w-12 shrink-0 text-[11px] font-bold tracking-wide text-gray-9 uppercase'>
                      {idx === 0
                        ? t`Where`
                        : draft.matchType === 'any'
                          ? t`Or`
                          : t`And`}
                    </span>
                    <InputSelect
                      className='w-48'
                      searchPlaceholder={t`Search fields...`}
                      searchable
                      options={conditionFields.map((f) => ({
                        id: f.key,
                        name: f.label,
                      }))}
                      value={
                        cond.field
                          ? {
                              id: cond.field,
                              name: conditionFieldLabel(
                                cond.field,
                                conditionFields,
                              ),
                            }
                          : null
                      }
                      onChange={(opt) => {
                        const field = opt && fieldOf(String(opt.id))
                        if (field) updateCondition(idx, emptyCondition(field))
                      }}
                    />
                    <InputSelect
                      className='w-36'
                      options={operatorOptions(cond.field)}
                      value={
                        operatorOptions(cond.field).find(
                          (o) => o.id === cond.op,
                        ) ?? null
                      }
                      onChange={(opt) =>
                        opt && updateCondition(idx, { op: String(opt.id) })
                      }
                    />
                    {conditionValueInput(cond, idx)}
                    <button
                      aria-label={t`Remove condition`}
                      className='flex size-7 shrink-0 items-center justify-center rounded-md border border-[var(--border-default)] text-gray-9 transition hover:border-red-6 hover:text-red-9 active:bg-red-2'
                      type='button'
                      onClick={() => removeCondition(idx)}
                    >
                      <Icon className='size-3.5' name='lucide:x' />
                    </button>
                  </div>
                ))}
                {draft.conditions.length === 0 && (
                  <div className='rounded-md border border-dashed border-[var(--border-default)] py-4 text-center text-xs text-gray-10'>
                    {t`No additional conditions — the trigger alone decides the match.`}
                  </div>
                )}
              </div>

              <button
                className='rounded-md border border-dashed border-primary-6 px-3 py-1.5 text-xs font-semibold text-primary-9 transition hover:bg-primary-2 active:bg-primary-3 disabled:opacity-50'
                disabled={conditionFields.length === 0}
                type='button'
                onClick={addCondition}
              >
                {t`+ Add condition`}
              </button>
            </div>

            {!isNoAction && (
              <>
                <div className='flex items-center justify-between rounded-lg border border-[var(--border-default)] bg-surface-muted px-4 py-3'>
                  <div>
                    <div className='text-13 font-semibold text-gray-13'>
                      {t`Needs admin approval`}
                    </div>
                    <div className='text-11.5 mt-0.5 text-gray-10'>
                      {draft.action === 'permanent_delete'
                        ? t`Always on for Permanent Delete: every document waits in the approval list.`
                        : t`Matched documents wait in the approval list until an admin approves or rejects each one.`}
                    </div>
                  </div>
                  <InputSwitch
                    disabled={draft.action === 'permanent_delete'}
                    checked={
                      draft.action === 'permanent_delete' ||
                      draft.requireApproval
                    }
                    onChange={(v) => update({ requireApproval: Boolean(v) })}
                  />
                </div>

                <div className='flex items-center justify-between rounded-lg border border-[var(--border-default)] bg-surface-muted px-4 py-3'>
                  <div>
                    <div className='text-13 font-semibold text-gray-13'>
                      {t`Notify the owner`}
                    </div>
                    <div className='text-11.5 mt-0.5 text-gray-10'>
                      {t`After the action, the person who uploaded each document gets one notice per run.`}
                    </div>
                  </div>
                  <InputSwitch
                    checked={draft.notifyOwner}
                    onChange={(v) => update({ notifyOwner: Boolean(v) })}
                  />
                </div>
              </>
            )}
          </div>
        </AnimateScale>
      )}

      {step === 2 && (
        <AnimateFadeIn delay={0.1} key='retention-step-2'>
          <div className='flex flex-col gap-4'>
            <div>
              <h2 className='text-15 font-semibold text-gray-13'>
                {t`Review & Apply`}
              </h2>
              <p className='mt-0.5 text-xs text-gray-11'>
                {t`Verify the configured policy before activating it for "${folderName}".`}
              </p>
            </div>

            <Divider />

            <div className='grid grid-cols-1 gap-2.5 sm:grid-cols-3'>
              <SummaryCard
                label={t`Policy Name`}
                value={draft.name || t`Untitled policy`}
              />
              <SummaryCard
                icon={selectedAction?.icon}
                label={t`Action`}
                value={selectedAction ? i18n._(selectedAction.name) : '—'}
              />
              <SummaryCard
                icon='tabler:clock-hour-4'
                label={t`Trigger`}
                value={`${trigger || '—'} > ${draft.durationValue} ${draft.durationUnit}`}
              />
            </div>

            <div className='space-y-2 rounded-lg border border-[var(--border-default)] bg-surface p-3.5 shadow-2xs'>
              <div className='flex items-center gap-1.5 border-b border-[var(--border-default)] pb-2.5 text-xs font-semibold text-gray-12'>
                <Icon
                  className='size-3.5 text-primary-9'
                  name='tabler:list-check'
                />
                {t`How this policy behaves`}
              </div>
              <p className='text-13 leading-relaxed text-gray-12'>
                {summary()}
              </p>
            </div>

            <Accordion defaultValue='matched-documents'>
              <AccordionItem
                value='matched-documents'
                label={
                  previewQuery.isFetching
                    ? t`Checking which documents match today...`
                    : t`Matched today: ${total} documents`
                }
              >
                <p className='mb-2 text-xs text-gray-10'>
                  {t`This uses the same check as the daily run, with this policy in its place among the folder's other rules. Nothing is changed yet.`}
                </p>
                {previewQuery.isError && (
                  <div className='rounded-md border border-red-4 bg-red-2 px-3 py-2 text-xs text-red-11'>
                    {t`The preview could not be loaded. Check the policy settings and try again.`}
                  </div>
                )}
                {(previewQuery.data?.warnings ?? []).map((w) => (
                  <div
                    className='mb-2 rounded-md border border-orange-3 bg-orange-2 px-3 py-2 text-xs text-orange-11'
                    key={w}
                  >
                    {w}
                  </div>
                ))}
                {(previewQuery.data?.rows.length ?? 0) > 0 ? (
                  <div className='divide-y divide-[var(--border-default)] rounded-md border border-[var(--border-default)]'>
                    {previewQuery.data!.rows.slice(0, 8).map((row) => (
                      <div
                        className='flex items-center justify-between gap-3 px-3 py-2 text-xs'
                        key={row.itemId}
                      >
                        <span className='flex min-w-0 items-center gap-2 font-medium text-gray-13'>
                          {/* Same file-type icon as the Folders file list. */}
                          <Icon
                            className='size-4 shrink-0'
                            name={getFileIcon(row.fileName || '')}
                          />
                          <span className='truncate'>
                            {row.fileName || t`(no name)`}
                          </span>
                        </span>
                        <span className='shrink-0 text-gray-10'>
                          {daysOld(row.ageDays)} ·{' '}
                          {i18n._(OUTCOME_LABELS[row.outcome])}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  !previewQuery.isFetching &&
                  !previewQuery.isError && (
                    <div className='rounded-md border border-dashed border-[var(--border-default)] py-6 text-center text-xs text-gray-10'>
                      {t`No documents currently match this rule.`}
                    </div>
                  )
                )}
                {(previewQuery.data?.total ?? 0) > 8 && (
                  <div className='mt-2 text-[11px] text-gray-10'>
                    {t`+ ${moreCount} more`}
                  </div>
                )}
              </AccordionItem>
            </Accordion>
          </div>
        </AnimateFadeIn>
      )}
    </AnimatePresence>
  )

  return (
    <div className='flex h-full min-h-0 w-full flex-1 flex-col overflow-hidden bg-gray-1'>
      <div className='mb-2 flex items-center justify-between border-b border-[var(--border-default)] px-4 py-3.5'>
        <div className='flex items-center gap-3'>
          <IconButton
            ariaLabel={t`Back`}
            color='gray'
            icon='lucide:arrow-left'
            size='sm'
            variant='ghost'
            onClick={onClose}
          />
          <div className='flex flex-col gap-0.5'>
            <h2 className='text-15 font-semibold tracking-tight text-gray-13'>
              {isEditing ? t`Edit Retention Policy` : t`Retention Policy Setup`}{' '}
              — {folderName}
            </h2>
            <p className='text-xs text-gray-11'>
              {t`Lifecycle rules for folder "${folderName}"`}
            </p>
          </div>
        </div>
      </div>

      <div className='grid min-h-0 flex-1 grid-cols-1 gap-0 xl:grid-cols-[290px_1fr]'>
        <aside className='hidden h-full border-r border-[var(--border-default)] bg-gray-1/30 pt-4 pr-3 pb-4 pl-4 xl:block'>
          <Stepper
            active={step}
            orientation='vertical'
            steps={formattedSteps}
            setActive={(s) => goToStep(s as Step)}
          />
        </aside>

        <div className='col-span-1 h-full w-full overflow-y-auto'>
          <div className='mx-auto w-full max-w-3xl px-6 py-5 pb-10 md:px-8 lg:px-10'>
            <InfoCard
              className='mb-5'
              description={i18n._(RETENTION_POLICY_GUIDES[step].description)}
              key={step}
              title={i18n._(RETENTION_POLICY_GUIDES[step].title)}
              showVideo
            />
            {renderStepContent()}

            <div className='mt-6 flex items-center justify-between border-t border-[var(--border-default)] pt-4'>
              <Button
                color='gray'
                disabled={step === 0}
                icon='lucide:arrow-left'
                label={t`Back`}
                size='sm'
                variant='outline'
                onClick={() => setStep((step - 1) as Step)}
              />

              {step === 2 ? (
                <Button
                  disabled={isSaving || !input}
                  loading={isSaving}
                  size='sm'
                  suffixIcon='tabler:arrow-right'
                  label={
                    isSaving
                      ? t`Saving...`
                      : isEditing
                        ? t`Save Policy`
                        : t`Activate Policy`
                  }
                  onClick={savePolicy}
                />
              ) : (
                <Button
                  label={t`Continue`}
                  size='sm'
                  suffixIcon='tabler:arrow-right'
                  onClick={() => goToStep((step + 1) as Step)}
                />
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

function SummaryCard({
  icon,
  label,
  value,
}: {
  icon?: string
  label: string
  value: string
}) {
  return (
    <div className='rounded-lg border border-[var(--border-default)] bg-surface px-3 py-2.5 shadow-2xs'>
      <div className='text-[11px] font-medium text-gray-11'>{label}</div>
      <div className='mt-0.5 flex items-center gap-1.5 truncate text-13 font-semibold text-gray-13'>
        {icon && <Icon className='size-3.5 text-primary-9' name={icon} />}
        {value}
      </div>
    </div>
  )
}
