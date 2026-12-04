import type { ReactNode } from 'react'
import { useLingui } from '@lingui/react/macro'
import type { Option } from '@/types/option'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputSelectMultiple from '@/components/base/inputs/InputSelectMultiple'
import InputText from '@/components/base/inputs/InputText'
import type { HumanTaskSectionProps } from './GeneralTab'
import {
  type DynamicUserFieldProblem,
  getDynamicUserFieldProblem,
} from './humanTaskIssues'

/** One way of picking who gets a Human task, backed by its on/off key in the step data. */
export interface AssigneeMethod {
  description: string
  enabled: boolean
  icon: string
  iconClassName: string
  key: string
  /** Who it adds, in plain words, while it is on. */
  summary: string
  title: string
  /** Its settings, shown while it is on. */
  content?: ReactNode
  setEnabled: (enabled: boolean) => void
}

const listNames = (options: Option[]) =>
  options.map((o) => String(o.name)).join(', ')

/**
 * The assignee methods of a Human task step, in the order the panel shows
 * them. Both the switch list (old layout) and the "Add who" picker (tabbed
 * panel) draw from this, so they write exactly the same step data.
 */
export default function useAssigneeMethods({
  actorNodeOptions,
  emailFieldOptions,
  fieldOptions,
  groupOptions,
  nodeData,
  noEmailOptionFieldIds,
  updateNodeData,
  userOptions,
}: HumanTaskSectionProps): AssigneeMethod[] {
  const { t } = useLingui()
  const selectedUsers: Option[] = Array.isArray(nodeData.selectedUsers)
    ? nodeData.selectedUsers
    : []
  const selectedGroups: Option[] = Array.isArray(nodeData.selectedGroups)
    ? nodeData.selectedGroups
    : []
  const dynamicUserFieldId = nodeData.dynamicUserField
    ? String(nodeData.dynamicUserField)
    : ''
  const dynamicUserField: Option | null =
    emailFieldOptions.find((o) => String(o.id) === dynamicUserFieldId) || null
  const actedStep =
    actorNodeOptions.find(
      (o) => String(o.id) === String(nodeData.actedActivityBlockId),
    ) || null

  const dynamicUserFieldErrors: Record<DynamicUserFieldProblem, string> = {
    gone: t`The selected field is no longer available on the form.`,
    missing: t`Select a field to assign this stage.`,
    noEmails: t`The selected field has no email addresses in its options.`,
    unsupported: t`The selected field type is not supported. Choose a select, choice or email field.`,
  }
  const dynamicUserFieldProblem = getDynamicUserFieldProblem({
    emailFieldOptions,
    fieldOptions,
    nodeData,
    noEmailOptionFieldIds,
  })

  const isStart = ['START', 'TRIGGER'].includes(
    String(nodeData.type || '').toUpperCase(),
  )

  const userNames = listNames(selectedUsers)
  const groupNames = listNames(selectedGroups)
  const fieldName = dynamicUserField ? String(dynamicUserField.name) : ''
  const masterColumn = String(nodeData.masterUserColumn || '').trim()
  const actedStepName = actedStep ? String(actedStep.name) : ''

  const methods: (AssigneeMethod | null)[] = [
    {
      content: (
        <InputSelectMultiple
          className='bg-surface'
          options={userOptions}
          placeholder='Select users...'
          value={selectedUsers}
          clearable
          searchable
          onChange={(val) => updateNodeData('selectedUsers', val)}
        />
      ),
      description: 'Assign specific users manually',
      enabled: !!nodeData.isUserEnabled,
      icon: 'lucide:user',
      iconClassName: 'text-purple-10 h-4 w-4 stroke-[2]',
      key: 'isUserEnabled',
      summary: userNames ? userNames : t`the users you pick (none yet)`,
      title: 'Users',
      setEnabled: (on) => updateNodeData('isUserEnabled', on),
    },
    isStart
      ? {
          description: 'Any signed-in portal user can start this workflow',
          enabled: !!nodeData.allowPortalUsers,
          icon: 'lucide:globe',
          iconClassName: 'text-teal-10 h-4 w-4 stroke-[2]',
          key: 'allowPortalUsers',
          summary: t`any signed-in portal user`,
          title: 'Portal Users',
          setEnabled: (on) => updateNodeData('allowPortalUsers', on),
        }
      : null,
    {
      content: (
        <InputSelectMultiple
          className='bg-surface'
          options={groupOptions}
          placeholder='Select groups...'
          value={selectedGroups}
          clearable
          searchable
          onChange={(val) => updateNodeData('selectedGroups', val)}
        />
      ),
      description: 'Assign specific user groups',
      enabled: !!nodeData.isGroupEnabled,
      icon: 'lucide:users-2',
      iconClassName: 'text-blue-10 h-4 w-4 stroke-[2]',
      key: 'isGroupEnabled',
      summary: groupNames
        ? t`everyone in ${groupNames}`
        : t`the groups you pick (none yet)`,
      title: 'Groups',
      setEnabled: (on) => updateNodeData('isGroupEnabled', on),
    },
    {
      description: "Route to the requester's direct manager",
      enabled: !!nodeData.isManagerEnabled,
      icon: 'lucide:user-check',
      iconClassName: 'text-green-10 h-4 w-4 stroke-[2]',
      key: 'isManagerEnabled',
      summary: t`the requester's manager`,
      title: 'Manager',
      setEnabled: (on) => updateNodeData('isManagerEnabled', on),
    },
    {
      description: 'Route back to the workflow initiator',
      enabled: !!nodeData.isToRequesterEnabled,
      icon: 'lucide:corner-up-left',
      iconClassName: 'text-orange-10 h-4 w-4 stroke-[2]',
      key: 'isToRequesterEnabled',
      summary: t`the requester`,
      title: 'To Requester',
      setEnabled: (on) => updateNodeData('isToRequesterEnabled', on),
    },
    {
      content: (
        <div className='space-y-3'>
          <div className='space-y-1'>
            <div className='text-12 font-medium text-gray-12'>
              {t`Assign User Based on Form Field`}
            </div>
            <div className='text-11 leading-tight text-gray-9'>
              {t`The request will go to the email address selected in this field.`}
            </div>
          </div>
          <div className='space-y-1.5'>
            <InputSelect
              className='bg-surface'
              label={t`Select Email Field`}
              options={emailFieldOptions}
              placeholder={t`Choose a field from the form...`}
              value={dynamicUserField}
              searchable
              error={
                dynamicUserFieldProblem
                  ? dynamicUserFieldErrors[dynamicUserFieldProblem]
                  : undefined
              }
              onChange={(val) =>
                updateNodeData('dynamicUserField', val ? String(val.id) : null)
              }
            />
            <div className='text-11 leading-tight text-gray-9'>
              {t`The selected field can contain one or more email addresses.`}
            </div>
          </div>
        </div>
      ),
      description: 'Assignee is read from a form field at runtime',
      enabled: !!nodeData.isDynamicUserEnabled,
      icon: 'lucide:zap',
      iconClassName: 'text-yellow-10 h-4 w-4 stroke-[2]',
      key: 'isDynamicUserEnabled',
      summary: fieldName
        ? t`the people in the form field "${fieldName}"`
        : t`the people in a form field (not chosen yet)`,
      title: 'Dynamic User (Form Input)',
      setEnabled: (on) => updateNodeData('isDynamicUserEnabled', on),
    },
    {
      content: (
        <div className='space-y-2'>
          <InputText
            placeholder='Master table column name'
            value={nodeData.masterUserColumn || ''}
            onChange={(val) => updateNodeData('masterUserColumn', val)}
          />
        </div>
      ),
      description: 'Look up the assignee from a master table column',
      enabled: !!nodeData.isMasterUserEnabled,
      icon: 'lucide:table',
      iconClassName: 'text-cyan-600 h-4 w-4 stroke-[2]',
      key: 'isMasterUserEnabled',
      summary: masterColumn
        ? t`the person in the master table column "${masterColumn}"`
        : t`the person in a master table column (not set yet)`,
      title: 'User from Master Table',
      setEnabled: (on) => updateNodeData('isMasterUserEnabled', on),
    },
    {
      content: (
        <InputSelect
          className='bg-surface'
          options={actorNodeOptions}
          placeholder='Select a prior step...'
          value={actedStep}
          searchable
          onChange={(val) =>
            updateNodeData('actedActivityBlockId', val?.id ?? null)
          }
        />
      ),
      description: 'Route to whoever acted on a prior step',
      enabled: !!nodeData.isActedActivityEnabled,
      icon: 'lucide:history',
      iconClassName: 'text-pink-10 h-4 w-4 stroke-[2]',
      key: 'isActedActivityEnabled',
      summary: actedStepName
        ? t`whoever acted on "${actedStepName}"`
        : t`whoever acted on an earlier step (not chosen yet)`,
      title: 'Acted Activity',
      setEnabled: (on) => updateNodeData('isActedActivityEnabled', on),
    },
    {
      description: 'Assign to designated workflow coordinators',
      enabled: !!nodeData.isCoordinatorEnabled,
      icon: 'lucide:shield',
      iconClassName: 'text-indigo-10 h-4 w-4 stroke-[2]',
      key: 'isCoordinatorEnabled',
      summary: t`the workflow coordinators`,
      title: 'Coordinator',
      setEnabled: (on) => updateNodeData('isCoordinatorEnabled', on),
    },
  ]

  return methods.filter((m): m is AssigneeMethod => m !== null)
}
