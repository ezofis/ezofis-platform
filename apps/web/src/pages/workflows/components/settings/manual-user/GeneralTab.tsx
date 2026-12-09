import { useLingui } from '@lingui/react/macro'
import type { Option } from '@/types/option'
import Icon from '@/components/base/icon/Icon'
import InputRadioCard from '@/components/base/inputs/InputRadioCard'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputSelectMultiple from '@/components/base/inputs/InputSelectMultiple'
import InputSwitch from '@/components/base/inputs/InputSwitch'
import InputText from '@/components/base/inputs/InputText'
import cn from '@/utils/cn'
import PeopleChipPicker from '../common/PeopleChipPicker'
import SettingsSection from '../common/SettingsSection'
import useAssigneeMethods from './useAssigneeMethods'

/** What every Human task settings group below needs. */
export interface HumanTaskSectionProps {
  actorNodeOptions: Option[]
  emailFieldOptions: Option[]
  fieldOptions: Option[]
  groupOptions: Option[]
  nodeData: Record<string, any>
  noEmailOptionFieldIds: string[]
  userOptions: Option[]
  updateNodeData: (key: string, value: any) => void
}

interface GeneralTabProps extends HumanTaskSectionProps {
  openSections: Record<string, boolean>
  onToggleSection: (key: string) => void
}

interface RowProps {
  checked: boolean
  description: string
  icon: string
  title: string
  children?: React.ReactNode
  /** Ignored: as in the design, the icon is black, and purple once the row is on. */
  iconClassName?: string
  onChange: (checked: boolean) => void
}

/** Who gets the task: users, groups, manager, requester, form field, ... */
export function AssigneeRows(props: HumanTaskSectionProps) {
  const methods = useAssigneeMethods(props)
  return (
    <div className='flex flex-col gap-2.5 py-1'>
      {methods.map((method) => (
        <AssigneeRow
          checked={method.enabled}
          description={method.description}
          icon={method.icon}
          iconClassName={method.iconClassName}
          key={method.key}
          title={method.title}
          onChange={method.setEnabled}
        >
          {method.content}
        </AssigneeRow>
      ))}
    </div>
  )
}

/**
 * The tabbed panel's "Can they pass it to someone else?" card: its switch sits in the card's
 * title row (see `ForwardingSwitch`), and once it is on the options show under a divider, as
 * in the design, not in a box of their own.
 */
export function ForwardingOptions(props: HumanTaskSectionProps) {
  if (!props.nodeData.internalForward) return null
  return (
    <div className='animate-in fade-in slide-in-from-top-1 flex flex-col gap-4 border-t border-wf-line pt-3 duration-200'>
      <ForwardingChoices {...props} />
    </div>
  )
}

/** Whether the person can forward the task, to whom, and with what rights. */
export function ForwardingRows(props: HumanTaskSectionProps) {
  const { nodeData, updateNodeData } = props
  return (
    <div className='flex flex-col gap-2.5 py-1'>
      <AssigneeRow
        checked={!!nodeData.internalForward}
        description='Let the assigned user forward this task to others'
        icon='lucide:share-2'
        iconClassName='text-violet-10 h-4 w-4 stroke-[2]'
        title='Internal Forward'
        onChange={(checked) => updateNodeData('internalForward', checked)}
      >
        <ForwardingFields {...props} />
      </AssigneeRow>
    </div>
  )
}

/** The on/off switch for forwarding, for the card's title row. */
export function ForwardingSwitch({
  nodeData,
  updateNodeData,
}: Pick<HumanTaskSectionProps, 'nodeData' | 'updateNodeData'>) {
  const { t } = useLingui()
  return (
    <InputSwitch
      aria-label={t`Allow forwarding`}
      checked={!!nodeData.internalForward}
      onChange={(checked) => updateNodeData('internalForward', checked)}
    />
  )
}

export default function GeneralTab({
  openSections,
  onToggleSection,
  ...props
}: GeneralTabProps) {
  return (
    <div className='flex flex-col gap-2.5'>
      <SettingsSection
        icon='lucide:settings-2'
        isOpen={openSections.assignees ?? true}
        title='Basic Setup'
        variant='premium'
        onToggle={() => onToggleSection('assignees')}
      >
        <AssigneeRows {...props} />
      </SettingsSection>

      <SettingsSection
        icon='lucide:forward'
        isOpen={openSections.forwarding ?? false}
        title='Forwarding & Delegation'
        variant='premium'
        onToggle={() => onToggleSection('forwarding')}
      >
        <ForwardingRows {...props} />
      </SettingsSection>

      <SettingsSection
        icon='lucide:git-merge'
        isOpen={openSections.multiApprover ?? false}
        title='Multi-Approver Logic'
        variant='premium'
        onToggle={() => onToggleSection('multiApprover')}
      >
        <MultiApproverFields {...props} />
      </SettingsSection>

      <SettingsSection
        icon='lucide:file-check-2'
        isOpen={openSections.taskRequirements ?? false}
        title='Task Requirements & Output'
        variant='premium'
        onToggle={() => onToggleSection('taskRequirements')}
      >
        <div className='flex flex-col gap-2.5 py-1'>
          <RequirementRows {...props} />
          <OutputRows {...props} />
        </div>
      </SettingsSection>
    </div>
  )
}

/** How many of several assignees must act before the request moves on. */
export function MultiApproverFields({
  nodeData,
  updateNodeData,
}: HumanTaskSectionProps) {
  const partialApproveOptions: Option[] = [
    { id: 'ALL', name: 'All actors must approve' },
    { id: 'ANY', name: 'Any single actor can act' },
  ]
  const fullApprovalActionOptions: Option[] = [
    { id: 'APPROVE', name: 'Approve' },
    { id: 'REJECT', name: 'Reject' },
  ]

  return (
    <div className='space-y-3 rounded-xl bg-surface p-4 shadow-sm'>
      <div className='space-y-1.5'>
        <div className='text-12 font-medium text-gray-12'>
          Multiple actors' approval
        </div>
        <InputSelect
          className='bg-surface'
          options={partialApproveOptions}
          value={
            partialApproveOptions.find(
              (o) => o.id === (nodeData.partialApprove || 'ALL'),
            ) || null
          }
          onChange={(val) => updateNodeData('partialApprove', val?.id ?? 'ALL')}
        />
      </div>
      <div className='space-y-1.5'>
        <div className='text-12 font-medium text-gray-12'>
          Full approval fallback action
        </div>
        <InputSelect
          className='bg-surface'
          options={fullApprovalActionOptions}
          value={
            fullApprovalActionOptions.find(
              (o) => o.id === nodeData.fullApprovalAction,
            ) || null
          }
          onChange={(val) =>
            updateNodeData('fullApprovalAction', val?.id ?? '')
          }
        />
      </div>
    </div>
  )
}

/** Files made when the person acts: form PDF, converted attachments, Excel/CSV. */
export function OutputRows({
  fieldOptions,
  nodeData,
  updateNodeData,
}: HumanTaskSectionProps) {
  const generatePDFFields: Option[] = Array.isArray(nodeData.generatePDFFields)
    ? fieldOptions.filter((o) =>
        nodeData.generatePDFFields.includes(String(o.id)),
      )
    : []
  const generateCSVFields: Option[] = Array.isArray(nodeData.generateCSVFields)
    ? fieldOptions.filter((o) =>
        nodeData.generateCSVFields.includes(String(o.id)),
      )
    : []

  return (
    <>
      <AssigneeRow
        checked={!!nodeData.generatePDF}
        description='Generate a PDF of selected form fields on completion'
        icon='lucide:file-text'
        iconClassName='text-red-10 h-4 w-4 stroke-[2]'
        title='Save Form as PDF'
        onChange={(checked) => updateNodeData('generatePDF', checked)}
      >
        <div className='space-y-3'>
          <InputSelectMultiple
            className='bg-surface'
            options={fieldOptions}
            placeholder='Select fields to include...'
            value={generatePDFFields}
            clearable
            searchable
            onChange={(val) =>
              updateNodeData(
                'generatePDFFields',
                val.map((v) => String(v.id)),
              )
            }
          />
          <div className='flex items-center justify-between'>
            <span className='text-12 text-gray-11'>Add footer</span>
            <InputSwitch
              checked={!!nodeData.hasFooter}
              onChange={(checked) => updateNodeData('hasFooter', checked)}
            />
          </div>
          {nodeData.hasFooter && (
            <InputText
              placeholder='Footer text'
              value={nodeData.footerText || ''}
              onChange={(val) => updateNodeData('footerText', val)}
            />
          )}
        </div>
      </AssigneeRow>
      <AssigneeRow
        checked={!!nodeData.convertAttachmentsToPdf}
        description='Convert Word attachments to PDF on completion and add them as the latest attachment'
        icon='lucide:file-output'
        iconClassName='text-red-10 h-4 w-4 stroke-[2]'
        title='Convert Attachments to PDF'
        onChange={(checked) =>
          updateNodeData('convertAttachmentsToPdf', checked)
        }
      />
      <AssigneeRow
        checked={!!nodeData.generateCSV}
        description='Export selected fields to Excel/CSV on completion'
        icon='lucide:sheet'
        iconClassName='text-green-10 h-4 w-4 stroke-[2]'
        title='Save Form as Excel'
        onChange={(checked) => updateNodeData('generateCSV', checked)}
      >
        <InputSelectMultiple
          className='bg-surface'
          options={fieldOptions}
          placeholder='Select fields to include...'
          value={generateCSVFields}
          clearable
          searchable
          onChange={(val) =>
            updateNodeData(
              'generateCSVFields',
              val.map((v) => String(v.id)),
            )
          }
        />
      </AssigneeRow>
    </>
  )
}

/** What the person must do before acting: attach, sign, e-sign; and the form-only view. */
export function RequirementRows({
  nodeData,
  updateNodeData,
}: HumanTaskSectionProps) {
  const { t } = useLingui()
  return (
    <>
      <AssigneeRow
        checked={!!nodeData.documentRequired}
        description='At least one attachment is required to act'
        icon='lucide:paperclip'
        iconClassName='text-red-10 h-4 w-4 stroke-[2]'
        title='Document Required'
        onChange={(checked) => updateNodeData('documentRequired', checked)}
      />
      <AssigneeRow
        checked={!!nodeData.userSignature}
        description='Requires a drawn or uploaded e-signature'
        icon='lucide:signature'
        iconClassName='text-teal-600 h-4 w-4 stroke-[2]'
        title='User Signature Required'
        onChange={(checked) => updateNodeData('userSignature', checked)}
      />
      <AssigneeRow
        checked={!!nodeData.documentSign}
        description='The users and groups assigned to this step sign a PDF attachment before acting; the signed PDF becomes the latest attachment. Word files cannot be signed.'
        icon='lucide:pen-line'
        iconClassName='text-primary-9 h-4 w-4 stroke-[2]'
        title='Document e-Sign'
        onChange={(checked) => updateNodeData('documentSign', checked)}
      />
      <AssigneeRow
        checked={!!nodeData.formView}
        description={t`At this stage the request page shows only the form, without the document preview or agent panels`}
        icon='lucide:layout-list'
        iconClassName='text-primary-9 h-4 w-4 stroke-[2]'
        title={t`Form View`}
        onChange={(checked) => updateNodeData('formView', checked)}
      />
    </>
  )
}

function AssigneeRow({
  checked,
  children,
  description,
  icon,
  title,
  onChange,
}: RowProps) {
  return (
    <div className='space-y-3 rounded-xl bg-surface p-4 shadow-sm'>
      <div className='flex items-center justify-between'>
        <div className='flex items-center gap-2.5'>
          <Icon
            name={icon}
            className={cn(
              'size-4 shrink-0 stroke-[2] transition-colors duration-150',
              checked ? 'text-wf-brand' : 'text-wf-ink',
            )}
          />
          <div className='flex flex-col space-y-1'>
            <span className='text-13 font-medium text-gray-12'>{title}</span>
            <span className='text-11 leading-tight text-gray-9'>
              {description}
            </span>
          </div>
        </div>
        <InputSwitch checked={checked} onChange={onChange} />
      </div>
      {checked && children && (
        <div className='animate-in fade-in slide-in-from-top-1 duration-200'>
          {children}
        </div>
      )}
    </div>
  )
}

/** As in the design: who it can go to (one picker for people and groups) and what the new person can do. */
function ForwardingChoices({
  groupOptions,
  nodeData,
  updateNodeData,
  userOptions,
}: HumanTaskSectionProps) {
  const { t } = useLingui()
  const ids = (v: unknown) => (Array.isArray(v) ? v.map(String) : [])
  const action =
    nodeData.forwardedUserAction === 'VIEW_ONLY'
      ? 'VIEW_ONLY'
      : 'APPROVE_REJECT'
  const roles = [
    {
      description: t`They act on it instead.`,
      id: 'APPROVE_REJECT',
      label: t`Take over the task`,
    },
    {
      description: t`They can see the request but can't act on it.`,
      id: 'VIEW_ONLY',
      label: t`View only`,
    },
  ] as const
  return (
    <>
      <div className='flex flex-col gap-1.5'>
        <span className='text-12 font-medium text-gray-11'>
          {t`Who can they forward it to?`}
        </span>
        <PeopleChipPicker
          addLabel={t`+ Person or group`}
          groups={groupOptions}
          people={userOptions}
          selectedGroups={ids(nodeData.internalForwardGroup)}
          selectedPeople={ids(nodeData.internalForwardUser)}
          onChange={({ groups, people }) => {
            updateNodeData('internalForwardUser', people)
            updateNodeData('internalForwardGroup', groups)
          }}
        />
      </div>
      <div className='flex flex-col gap-1.5'>
        <span className='text-12 font-medium text-gray-11'>
          {t`What can the new person do?`}
        </span>
        <div
          className='grid grid-cols-1 gap-2 sm:grid-cols-2'
          role='radiogroup'
        >
          {roles.map((r) => (
            <InputRadioCard
              checked={action === r.id}
              className='p-3 transition-all duration-200 hover:border-primary-5 active:scale-[0.99]'
              description={r.description}
              key={r.id}
              label={r.label}
              size='sm'
              value={r.id}
              onClick={() => updateNodeData('forwardedUserAction', r.id)}
            />
          ))}
        </div>
      </div>
    </>
  )
}

/** Who the task can go to, and what the new person may do. */
function ForwardingFields({
  groupOptions,
  nodeData,
  updateNodeData,
  userOptions,
}: HumanTaskSectionProps) {
  const internalForwardUser: Option[] = Array.isArray(
    nodeData.internalForwardUser,
  )
    ? userOptions.filter((o) =>
        nodeData.internalForwardUser.includes(String(o.id)),
      )
    : []
  const internalForwardGroup: Option[] = Array.isArray(
    nodeData.internalForwardGroup,
  )
    ? groupOptions.filter((o) =>
        nodeData.internalForwardGroup.includes(String(o.id)),
      )
    : []
  const forwardActionOptions: Option[] = [
    { id: 'APPROVE_REJECT', name: 'Approve / Reject' },
    { id: 'VIEW_ONLY', name: 'View Only' },
  ]

  return (
    <div className='space-y-3'>
      <div className='space-y-1.5'>
        <div className='text-12 font-medium text-gray-12'>
          Forwarded user action
        </div>
        <InputSelect
          className='bg-surface'
          options={forwardActionOptions}
          value={
            forwardActionOptions.find(
              (o) => o.id === nodeData.forwardedUserAction,
            ) || null
          }
          onChange={(val) =>
            updateNodeData('forwardedUserAction', val?.id ?? '')
          }
        />
      </div>
      <div className='space-y-1.5'>
        <div className='text-12 font-medium text-gray-12'>
          Forwardable to users
        </div>
        <InputSelectMultiple
          className='bg-surface'
          options={userOptions}
          placeholder='Select users...'
          value={internalForwardUser}
          clearable
          searchable
          onChange={(val) =>
            updateNodeData(
              'internalForwardUser',
              val.map((v) => String(v.id)),
            )
          }
        />
      </div>
      <div className='space-y-1.5'>
        <div className='text-12 font-medium text-gray-12'>
          Forwardable to groups
        </div>
        <InputSelectMultiple
          className='bg-surface'
          options={groupOptions}
          placeholder='Select groups...'
          value={internalForwardGroup}
          clearable
          searchable
          onChange={(val) =>
            updateNodeData(
              'internalForwardGroup',
              val.map((v) => String(v.id)),
            )
          }
        />
      </div>
    </div>
  )
}
