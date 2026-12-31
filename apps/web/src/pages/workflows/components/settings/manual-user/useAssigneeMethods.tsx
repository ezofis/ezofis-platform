import type { ReactNode } from 'react'
import { plural } from '@lingui/core/macro'
import { useLingui } from '@lingui/react/macro'
import type { Option } from '@/types/option'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputText from '@/components/base/inputs/InputText'
import type { HumanTaskSectionProps } from './GeneralTab'
import useWorkflowStore from '../../../stores/useWorkflowStore'
import OptionChipPicker from '../common/OptionChipPicker'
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
  /** For a list (people, groups) once added: how many are picked, shown in place of the description. */
  countLabel?: string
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
  // A person saved by id only (a workflow made from a template) comes back as "User <id>"; show the real name from the users list.
  const selectedUsers: Option[] = Array.isArray(nodeData.selectedUsers)
    ? nodeData.selectedUsers.map((u: Option) => {
        const known = userOptions.find((o) => String(o.id) === String(u.id))
        return known && (!u.name || String(u.name) === `User ${u.id}`)
          ? { ...u, name: known.name }
          : u
      })
    : []
  const selectedGroups: Option[] = Array.isArray(nodeData.selectedGroups)
    ? nodeData.selectedGroups
    : []
  // Step coordinators: picked from the workflow's General coordinators when any
  // are set there, otherwise from every user. Stored as user ids.
  const workflowCoordinators = useWorkflowStore((s) => s.coordinators)
  const coordinatorOptions: Option[] = workflowCoordinators.length
    ? userOptions.filter((o) => workflowCoordinators.includes(String(o.id)))
    : userOptions
  const selectedCoordinators: Option[] = Array.isArray(
    nodeData.selectedCoordinators,
  )
    ? coordinatorOptions.filter((o) =>
        nodeData.selectedCoordinators.includes(String(o.id)),
      )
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

  const allUsers = Boolean(nodeData.allUsers)
  const userNames = listNames(selectedUsers)
  const groupNames = listNames(selectedGroups)
  const fieldName = dynamicUserField ? String(dynamicUserField.name) : ''
  const masterColumn = String(nodeData.masterUserColumn || '').trim()
  const actedStepName = actedStep ? String(actedStep.name) : ''

  const methods: (AssigneeMethod | null)[] = [
    {
      description: t`Everyone in your organization, including people added later`,
      enabled: allUsers,
      icon: 'lucide:users',
      iconClassName: 'text-purple-10 h-4 w-4 stroke-[2]',
      key: 'allUsers',
      summary: t`all users`,
      title: t`All users`,
      setEnabled: (on) => {
        // Only the flag is saved. It covers every person and group, so those two are cleared.
        updateNodeData('allUsers', on)
        if (!on) return
        updateNodeData('isUserEnabled', false)
        updateNodeData('selectedUsers', [])
        updateNodeData('isGroupEnabled', false)
        updateNodeData('selectedGroups', [])
      },
    },
    {
      content: (
        <OptionChipPicker
          addLabel={t`+ Add person`}
          icon='lucide:user'
          options={userOptions}
          value={selectedUsers}
          onChange={(val) => updateNodeData('selectedUsers', val)}
        />
      ),
      countLabel: selectedUsers.length
        ? plural(selectedUsers.length, { other: '# people', one: '# person' })
        : t`None picked yet`,
      description: t`Pick people by name`,
      enabled: !!nodeData.isUserEnabled,
      icon: 'lucide:user',
      iconClassName: 'text-purple-10 h-4 w-4 stroke-[2]',
      key: 'isUserEnabled',
      summary: userNames ? userNames : t`the people you pick`,
      title: t`Specific people`,
      setEnabled: (on) => {
        updateNodeData('isUserEnabled', on)
        // Removing the method also drops who was picked, so they are not saved with the step.
        if (!on) updateNodeData('selectedUsers', [])
      },
    },
    isStart
      ? {
          description: t`Any signed-in portal user can start this workflow`,
          enabled: !!nodeData.allowPortalUsers,
          icon: 'lucide:globe',
          iconClassName: 'text-teal-10 h-4 w-4 stroke-[2]',
          key: 'allowPortalUsers',
          summary: t`any signed-in portal user`,
          title: t`Any portal user`,
          setEnabled: (on) => updateNodeData('allowPortalUsers', on),
        }
      : null,
    {
      content: (
        <OptionChipPicker
          addLabel={t`+ Add group`}
          icon='lucide:users'
          options={groupOptions}
          value={selectedGroups}
          onChange={(val) => updateNodeData('selectedGroups', val)}
        />
      ),
      countLabel: selectedGroups.length
        ? plural(selectedGroups.length, { other: '# groups', one: '# group' })
        : t`None picked yet`,
      description: t`Everyone in the group gets it`,
      enabled: !!nodeData.isGroupEnabled,
      icon: 'lucide:users-2',
      iconClassName: 'text-blue-10 h-4 w-4 stroke-[2]',
      key: 'isGroupEnabled',
      summary: groupNames ? t`everyone in ${groupNames}` : t`a group`,
      title: t`A group`,
      setEnabled: (on) => {
        updateNodeData('isGroupEnabled', on)
        // Removing the method also drops who was picked, so they are not saved with the step.
        if (!on) updateNodeData('selectedGroups', [])
      },
    },
    {
      description: t`Their direct manager, from the org chart`,
      enabled: !!nodeData.isManagerEnabled,
      icon: 'lucide:user-check',
      iconClassName: 'text-green-10 h-4 w-4 stroke-[2]',
      key: 'isManagerEnabled',
      summary: t`the requester's manager`,
      title: t`The requester's manager`,
      setEnabled: (on) => updateNodeData('isManagerEnabled', on),
    },
    {
      description: t`The person who started the request`,
      enabled: !!nodeData.isToRequesterEnabled,
      icon: 'lucide:corner-up-left',
      iconClassName: 'text-orange-10 h-4 w-4 stroke-[2]',
      key: 'isToRequesterEnabled',
      summary: t`the requester`,
      title: t`The requester`,
      setEnabled: (on) => updateNodeData('isToRequesterEnabled', on),
    },
    {
      content: (
        <InputSelect
          className='bg-surface'
          label={t`Form field`}
          options={emailFieldOptions}
          placeholder={t`Choose a field from the form`}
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
      ),
      description: t`Read from a form field when the request arrives`,
      enabled: !!nodeData.isDynamicUserEnabled,
      icon: 'lucide:zap',
      iconClassName: 'text-yellow-10 h-4 w-4 stroke-[2]',
      key: 'isDynamicUserEnabled',
      summary: fieldName
        ? t`the people in the form field "${fieldName}"`
        : t`the people in a form field (not chosen yet)`,
      title: t`Person named in the form`,
      setEnabled: (on) => updateNodeData('isDynamicUserEnabled', on),
    },
    {
      content: (
        <InputText
          label={t`Column with the person`}
          placeholder={t`Master table column name`}
          value={nodeData.masterUserColumn || ''}
          onChange={(val) => updateNodeData('masterUserColumn', val)}
        />
      ),
      description: t`Find the person in a table column`,
      enabled: !!nodeData.isMasterUserEnabled,
      icon: 'lucide:table',
      iconClassName: 'text-cyan-600 h-4 w-4 stroke-[2]',
      key: 'isMasterUserEnabled',
      summary: masterColumn
        ? t`the person in the master table column "${masterColumn}"`
        : t`the person in a master table column (not set yet)`,
      title: t`Look up in a table`,
      setEnabled: (on) => updateNodeData('isMasterUserEnabled', on),
    },
    {
      content: (
        <InputSelect
          className='bg-surface'
          label={t`Earlier step`}
          options={actorNodeOptions}
          placeholder={t`Choose an earlier step`}
          value={actedStep}
          searchable
          onChange={(val) =>
            updateNodeData('actedActivityBlockId', val?.id ?? null)
          }
        />
      ),
      description: t`The same person who handled that step`,
      enabled: !!nodeData.isActedActivityEnabled,
      icon: 'lucide:history',
      iconClassName: 'text-pink-10 h-4 w-4 stroke-[2]',
      key: 'isActedActivityEnabled',
      summary: actedStepName
        ? t`whoever acted on "${actedStepName}"`
        : t`whoever acted on an earlier step (not chosen yet)`,
      title: t`Whoever acted on an earlier step`,
      setEnabled: (on) => updateNodeData('isActedActivityEnabled', on),
    },
    {
      content: (
        <OptionChipPicker
          addLabel={t`+ Add coordinator`}
          icon='lucide:shield'
          options={coordinatorOptions}
          value={selectedCoordinators}
          onChange={(val) =>
            updateNodeData(
              'selectedCoordinators',
              val.map((o) => String(o.id)),
            )
          }
        />
      ),
      description: t`The coordinators set in Workflow settings`,
      enabled: !!nodeData.isCoordinatorEnabled,
      icon: 'lucide:shield',
      iconClassName: 'text-indigo-10 h-4 w-4 stroke-[2]',
      key: 'isCoordinatorEnabled',
      summary: t`the workflow coordinators`,
      title: t`The workflow coordinators`,
      setEnabled: (on) => updateNodeData('isCoordinatorEnabled', on),
    },
  ]

  // Nobody has started the request yet, so these cannot name who starts it.
  // One already switched on stays listed so it can be switched off.
  const notForStart = [
    'isManagerEnabled',
    'isToRequesterEnabled',
    'isActedActivityEnabled',
  ]
  // "All users" already covers anyone picked by name or group.
  const coveredByAll = ['isUserEnabled', 'isGroupEnabled']
  return methods.filter(
    (m): m is AssigneeMethod =>
      m !== null &&
      !(allUsers && coveredByAll.includes(m.key)) &&
      (!isStart || m.enabled || !notForStart.includes(m.key)),
  )
}
