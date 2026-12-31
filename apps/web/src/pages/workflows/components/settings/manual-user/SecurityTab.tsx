import { useQuery } from '@tanstack/react-query'
import { useMemo } from 'react'
import type { Option } from '@/types/option'
import { requestApi } from '@/api/requests/requests'
import Icon from '@/components/base/icon/Icon'
import InputLabel from '@/components/base/inputs/InputLabel'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputSelectMultiple from '@/components/base/inputs/InputSelectMultiple'
import useWorkflowStore from '../../../stores/useWorkflowStore'
import { generateId } from '../../../utils/generateId'
import {
  sameFormId,
  STAGE_FIELD_SETTING_KEYS,
  stageFieldSettingsFor,
} from '../../../utils/multiForm'
import FormFieldAccessTable from './FormFieldAccessTable'
import {
  applyPanelSelection,
  formFieldPanelOptions,
  type PanelOption,
  selectedPanelIds,
} from './securityPanels'
import StageFormAccessSection from './StageFormAccessSection'

interface AccessRule {
  formFields: string[]
  id: string
  userId: string
  visibilityMode?: 'HIDE' | 'SHOW'
}

const accessModeOptions: Option[] = [
  { id: 'ALL', name: 'All fields' },
  { id: 'NONE', name: 'No fields' },
  { id: 'CUSTOM', name: 'Custom' },
]

const visibilityActionOptions: Option[] = [
  { id: 'HIDE', name: 'Hide selected fields' },
  { id: 'SHOW', name: 'Show only selected fields' },
]

interface SecurityTabProps {
  fieldOptions: Option[]
  nodeData: Record<string, any>
  userOptions: Option[]
  assignedUsers?: Option[]
  panelOptions?: PanelOption[]
  updateNodeData: (key: string, value: any) => void
}

export default function SecurityTab({
  assignedUsers = [],
  fieldOptions,
  nodeData,
  panelOptions = [],
  updateNodeData,
  userOptions,
}: SecurityTabProps) {
  const multiForm = useWorkflowStore((s) => s.multiForm)
  const firstFormId = multiForm.forms[0]?.formId ?? ''
  const fieldSettingsProps = {
    assignedUsers,
    firstFormFieldOptions: fieldOptions,
    firstFormPanelOptions: panelOptions,
    stageData: nodeData,
    updateStageData: updateNodeData,
    userOptions,
  }

  // Multi-form: each form card in "Form access at this stage" opens its own field settings.
  if (multiForm.enabled)
    return (
      <div className='flex flex-col gap-2.5'>
        <StageFormAccessSection
          nodeData={nodeData}
          updateNodeData={updateNodeData}
          renderFieldSettings={(formId, access) => (
            <FormFieldAccessTable
              firstFormFieldOptions={fieldOptions}
              firstFormPanelOptions={panelOptions}
              formId={formId}
              isFirstForm={sameFormId(formId, firstFormId)}
              stageData={nodeData}
              updateStageData={updateNodeData}
              viewOnly={access === 'VIEW'}
            />
          )}
        />
      </div>
    )

  return <FormFieldSettings {...fieldSettingsProps} formId='' isFirstForm />
}

function AccessRuleEditor({
  assignedUsers = [],
  fieldOptions,
  isVisibilityRules = false,
  panelOptions = [],
  rules,
  userOptions,
  onChange,
}: {
  assignedUsers?: Option[]
  fieldOptions: Option[]
  isVisibilityRules?: boolean
  panelOptions?: PanelOption[]
  rules: AccessRule[]
  userOptions: Option[]
  onChange: (rules: AccessRule[]) => void
}) {
  const isSingleUser = assignedUsers.length === 1
  const singleUser = isSingleUser ? assignedUsers[0] : null
  const availableUsers = assignedUsers.length > 0 ? assignedUsers : userOptions

  const addRule = () =>
    onChange([
      ...rules,
      {
        formFields: [],
        id: generateId(),
        userId: singleUser ? String(singleUser.id) : '',
        visibilityMode: 'HIDE',
      },
    ])

  const removeRule = (id: string) => onChange(rules.filter((r) => r.id !== id))

  const updateRule = (id: string, patch: Partial<AccessRule>) =>
    onChange(rules.map((r) => (r.id === id ? { ...r, ...patch } : r)))

  return (
    <div className='space-y-2'>
      {rules.map((rule) => {
        const currentMode = rule.visibilityMode || 'HIDE'
        return (
          <div
            className='flex items-start gap-2 rounded-xl bg-surface p-3 shadow-sm'
            key={rule.id}
          >
            {isSingleUser ? (
              <div className='flex min-w-0 flex-1 flex-col gap-2'>
                {isVisibilityRules && (
                  <div className='space-y-1'>
                    <span className='text-[11px] font-medium text-gray-10'>
                      Action
                    </span>
                    <InputSelect
                      className='bg-surface'
                      options={visibilityActionOptions}
                      value={
                        visibilityActionOptions.find(
                          (o) => o.id === currentMode,
                        ) || visibilityActionOptions[0]
                      }
                      onChange={(val) =>
                        updateRule(rule.id, {
                          visibilityMode:
                            (val?.id as 'HIDE' | 'SHOW') ?? 'HIDE',
                        })
                      }
                    />
                  </div>
                )}
                <PanelPicker
                  isVisibilityRules={isVisibilityRules}
                  mode={currentMode}
                  panelOptions={panelOptions}
                  rule={rule}
                  onChange={(formFields) =>
                    updateRule(rule.id, {
                      formFields,
                      userId: String(singleUser?.id || ''),
                    })
                  }
                />
                <div className='space-y-1'>
                  {isVisibilityRules && (
                    <span className='text-[11px] font-medium text-gray-10'>
                      {currentMode === 'HIDE'
                        ? 'Fields to Hide'
                        : 'Fields to Show'}
                    </span>
                  )}
                  <InputSelectMultiple
                    className='bg-surface'
                    maxDisplayCount={3}
                    options={fieldOptions}
                    placeholder='Select form fields...'
                    clearable
                    searchable
                    value={fieldOptions.filter((f) =>
                      rule.formFields.includes(String(f.id)),
                    )}
                    onChange={(val) =>
                      updateRule(rule.id, {
                        formFields: val.map((v) => String(v.id)),
                        userId: String(singleUser?.id || ''),
                      })
                    }
                  />
                </div>
              </div>
            ) : (
              <div className='flex min-w-0 flex-1 flex-col gap-2'>
                <div className='space-y-1'>
                  <span className='text-[11px] font-medium text-gray-10'>
                    User
                  </span>
                  <InputSelect
                    className='bg-surface'
                    options={availableUsers}
                    placeholder='Select user...'
                    searchable
                    value={
                      availableUsers.find(
                        (o) => String(o.id) === rule.userId,
                      ) ||
                      userOptions.find((o) => String(o.id) === rule.userId) ||
                      null
                    }
                    onChange={(val) =>
                      updateRule(rule.id, { userId: val ? String(val.id) : '' })
                    }
                  />
                </div>
                {isVisibilityRules && (
                  <div className='space-y-1'>
                    <span className='text-[11px] font-medium text-gray-10'>
                      Action
                    </span>
                    <InputSelect
                      className='bg-surface'
                      options={visibilityActionOptions}
                      value={
                        visibilityActionOptions.find(
                          (o) => o.id === currentMode,
                        ) || visibilityActionOptions[0]
                      }
                      onChange={(val) =>
                        updateRule(rule.id, {
                          visibilityMode:
                            (val?.id as 'HIDE' | 'SHOW') ?? 'HIDE',
                        })
                      }
                    />
                  </div>
                )}
                <PanelPicker
                  isVisibilityRules={isVisibilityRules}
                  mode={currentMode}
                  panelOptions={panelOptions}
                  rule={rule}
                  onChange={(formFields) => updateRule(rule.id, { formFields })}
                />
                <div className='space-y-1'>
                  <span className='text-[11px] font-medium text-gray-10'>
                    {isVisibilityRules
                      ? currentMode === 'HIDE'
                        ? 'Fields to Hide'
                        : 'Fields to Show'
                      : 'Form Fields'}
                  </span>
                  <InputSelectMultiple
                    className='bg-surface'
                    maxDisplayCount={3}
                    options={fieldOptions}
                    placeholder='Select form fields...'
                    clearable
                    searchable
                    value={fieldOptions.filter((f) =>
                      rule.formFields.includes(String(f.id)),
                    )}
                    onChange={(val) =>
                      updateRule(rule.id, {
                        formFields: val.map((v) => String(v.id)),
                      })
                    }
                  />
                </div>
              </div>
            )}
            <button
              className='mt-1 shrink-0 p-1.5 text-gray-8 transition-colors hover:text-red-9'
              title='Remove rule'
              type='button'
              onClick={() => removeRule(rule.id)}
            >
              <Icon className='h-4 w-4' name='lucide:x' />
            </button>
          </div>
        )
      })}
      <button
        className='flex w-full items-center justify-center gap-2 rounded-xl border border-dashed border-gray-6 py-2 text-12 font-medium text-gray-9 transition-all hover:border-primary-9 hover:bg-blue-2 hover:text-primary-11 active:scale-[0.99]'
        type='button'
        onClick={addRule}
      >
        <Icon className='h-3.5 w-3.5' name='lucide:plus' />
        <span>Add Rule</span>
      </button>
    </div>
  )
}

/**
 * Editable / Visible / Mandatory fields for one form. The first form (or a one-form workflow)
 * keeps them on the stage as before; the other forms keep them in `formFieldAccess[formId]`.
 */
function FormFieldSettings({
  assignedUsers = [],
  firstFormFieldOptions,
  firstFormPanelOptions,
  formId,
  isFirstForm,
  stageData,
  updateStageData,
  userOptions,
}: {
  assignedUsers?: Option[]
  firstFormFieldOptions: Option[]
  firstFormPanelOptions: PanelOption[]
  formId: string
  isFirstForm: boolean
  stageData: Record<string, any>
  userOptions: Option[]
  updateStageData: (key: string, value: any) => void
}) {
  const { data: otherFormOptions } = useQuery({
    enabled: !isFirstForm && Boolean(formId),
    queryKey: ['stage-security-form-fields', formId],
    queryFn: async () =>
      formFieldPanelOptions(
        (await requestApi.getForm(formId as any))?.formJson,
      ),
  })
  const fieldOptions: Option[] = isFirstForm
    ? firstFormFieldOptions
    : (otherFormOptions?.fields ?? [])
  const panelOptions: PanelOption[] = isFirstForm
    ? firstFormPanelOptions
    : (otherFormOptions?.panels ?? [])
  const nodeData = isFirstForm
    ? stageData
    : stageFieldSettingsFor(stageData, formId, false)
  const updateNodeData = (key: string, value: any) => {
    if (isFirstForm) {
      updateStageData(key, value)
      return
    }
    const all = { ...(stageData.formFieldAccess || {}) }
    const existingKey =
      Object.keys(all).find((k) => sameFormId(k, formId)) ?? formId
    const current = Object.fromEntries(
      STAGE_FIELD_SETTING_KEYS.filter(
        (k) => all[existingKey]?.[k] !== undefined,
      ).map((k) => [k, all[existingKey][k]]),
    )
    all[existingKey] = { ...current, [key]: value }
    updateStageData('formFieldAccess', all)
  }

  const formEditAccess = nodeData.formEditAccess || 'ALL'
  const formVisibilityAccess = nodeData.formVisibilityAccess || 'ALL'
  const formEditControls: AccessRule[] = Array.isArray(
    nodeData.formEditControls,
  )
    ? nodeData.formEditControls
    : []
  const formSecureControls: AccessRule[] = Array.isArray(
    nodeData.formSecureControls,
  )
    ? nodeData.formSecureControls
    : []
  const mandatoryFields: Option[] = Array.isArray(nodeData.mandatoryFields)
    ? fieldOptions.filter((f) =>
        nodeData.mandatoryFields.includes(String(f.id)),
      )
    : []

  const effectiveAssignedUsers = useMemo(() => {
    if (Array.isArray(assignedUsers) && assignedUsers.length > 0) {
      return assignedUsers
    }
    if (nodeData.allUsers) return userOptions
    if (
      Array.isArray(nodeData.selectedUsers) &&
      nodeData.selectedUsers.length > 0
    ) {
      return nodeData.selectedUsers
    }
    if (Array.isArray(nodeData.users) && nodeData.users.length > 0) {
      return userOptions.filter((u) => nodeData.users.includes(String(u.id)))
    }
    return []
  }, [
    assignedUsers,
    nodeData.allUsers,
    nodeData.selectedUsers,
    nodeData.users,
    userOptions,
  ])

  return (
    <div className='flex flex-col gap-2.5'>
      <div className='space-y-3 rounded-xl bg-surface-muted p-3'>
        <div className='flex items-center gap-2.5 px-1'>
          <Icon className='h-4 w-4 text-purple-10' name='lucide:edit-3' />
          <div className='flex flex-col space-y-1'>
            <span className='text-13 font-medium text-gray-12'>
              Editable Fields
            </span>
            <span className='text-11 leading-tight text-gray-9'>
              Which fields this user can edit at this step
            </span>
          </div>
        </div>
        <InputSelect
          className='bg-surface'
          options={accessModeOptions}
          value={accessModeOptions.find((o) => o.id === formEditAccess) || null}
          onChange={(val) => updateNodeData('formEditAccess', val?.id ?? 'ALL')}
        />
        {formEditAccess === 'CUSTOM' && (
          <div className='animate-in fade-in slide-in-from-top-1 duration-200'>
            <AccessRuleEditor
              assignedUsers={effectiveAssignedUsers}
              fieldOptions={fieldOptions}
              panelOptions={panelOptions}
              rules={formEditControls}
              userOptions={userOptions}
              onChange={(rules) => updateNodeData('formEditControls', rules)}
            />
          </div>
        )}
      </div>

      <div className='space-y-3 rounded-xl bg-surface-muted p-3'>
        <div className='flex items-center gap-2.5 px-1'>
          <Icon className='h-4 w-4 text-blue-10' name='lucide:eye' />
          <div className='flex flex-col space-y-1'>
            <span className='text-13 font-medium text-gray-12'>
              Visible Fields
            </span>
            <span className='text-11 leading-tight text-gray-9'>
              Which fields are shown or hidden for this user
            </span>
          </div>
        </div>
        <InputSelect
          className='bg-surface'
          options={accessModeOptions}
          value={
            accessModeOptions.find((o) => o.id === formVisibilityAccess) || null
          }
          onChange={(val) =>
            updateNodeData('formVisibilityAccess', val?.id ?? 'ALL')
          }
        />
        {formVisibilityAccess === 'CUSTOM' && (
          <div className='animate-in fade-in slide-in-from-top-1 duration-200'>
            <AccessRuleEditor
              assignedUsers={effectiveAssignedUsers}
              fieldOptions={fieldOptions}
              panelOptions={panelOptions}
              rules={formSecureControls}
              userOptions={userOptions}
              isVisibilityRules
              onChange={(rules) => updateNodeData('formSecureControls', rules)}
            />
          </div>
        )}
      </div>

      <div className='space-y-2 rounded-xl bg-surface-muted p-3'>
        <InputLabel label='Mandatory Fields' />
        <span className='block text-11 leading-tight text-gray-9'>
          These fields must be filled before the step can be completed
        </span>
        <InputSelectMultiple
          className='bg-surface'
          maxDisplayCount={3}
          options={fieldOptions}
          placeholder='Select fields...'
          value={mandatoryFields}
          clearable
          searchable
          onChange={(val) =>
            updateNodeData(
              'mandatoryFields',
              val.map((v) => String(v.id)),
            )
          }
        />
      </div>
    </div>
  )
}

/** Pick whole panels: adds or removes all of a panel's fields in the rule. */
function PanelPicker({
  isVisibilityRules,
  mode,
  panelOptions,
  rule,
  onChange,
}: {
  isVisibilityRules: boolean
  mode: 'HIDE' | 'SHOW'
  panelOptions: PanelOption[]
  rule: AccessRule
  onChange: (formFields: string[]) => void
}) {
  if (panelOptions.length === 0) return null
  const options: Option[] = panelOptions.map((p) => ({
    id: p.id,
    name: p.name,
  }))
  const picked = selectedPanelIds(panelOptions, rule.formFields)
  return (
    <div className='space-y-1'>
      <span className='text-[11px] font-medium text-gray-10'>
        {isVisibilityRules
          ? mode === 'HIDE'
            ? 'Panels to Hide'
            : 'Panels to Show'
          : 'Panels'}
      </span>
      <InputSelectMultiple
        className='bg-surface'
        maxDisplayCount={3}
        options={options}
        placeholder='Select whole panels...'
        value={options.filter((o) => picked.includes(String(o.id)))}
        clearable
        searchable
        onChange={(val) =>
          onChange(
            applyPanelSelection(
              panelOptions,
              rule.formFields,
              val.map((v) => String(v.id)),
            ),
          )
        }
      />
    </div>
  )
}
