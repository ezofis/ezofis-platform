import type { Option } from '@/types/option'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputSwitch from '@/components/base/inputs/InputSwitch'
import InputText from '@/components/base/inputs/InputText'
import { isSubWorkflowIdSet } from '@/features/sub-workflow/utils/blockSettings'
import SubWorkflowPicker from '../common/SubWorkflowPicker'

interface Props {
  nodeData: Record<string, any>
  tableOptions?: (Option & { columns: Option[] })[]
  updateNodeData: (key: string, value: any) => void
}

// V5 "Workflow Initiator": lets the user working this step start a request
// in another workflow, linked to the current one as a sub-process. Saved on
// the block as `workflowInitiator` + `subWorkflowId`; export clears both
// when the switch is off or no workflow is picked.
export default function WorkflowInitiatorTab({
  nodeData,
  tableOptions = [],
  updateNodeData,
}: Props) {
  const enabled = Boolean(nodeData.workflowInitiator)
  const hasTarget = isSubWorkflowIdSet(nodeData.subWorkflowId)

  // "Start a sub-workflow for each matching table row": run by the API after
  // this step's action (and at start for the first step). One sub-request per
  // row; a row that already has one is skipped.
  const rowSub: Record<string, any> = nodeData.rowSubWorkflow || {}
  const setRowSub = (patch: Record<string, any>) =>
    updateNodeData('rowSubWorkflow', { ...rowSub, ...patch })
  const table = tableOptions.find((o) => o.id === rowSub.tableFieldId)
  const columns = table?.columns || []
  const pick = (list: Option[], id?: string) =>
    list.find((o) => String(o.id) === String(id)) || null

  const handleToggle = (checked: boolean) => {
    updateNodeData('workflowInitiator', checked)
    if (!checked) {
      updateNodeData('subWorkflowId', 0)
      updateNodeData('subWorkflowName', '')
    }
  }

  return (
    <div className='space-y-3.5'>
      <div className='flex items-start justify-between gap-3'>
        <div>
          <p className='text-13 font-medium text-gray-12'>Workflow Initiator</p>
          <p className='mt-0.5 text-xs text-gray-10'>
            Show an "Initiate" button on requests at this step that starts a
            linked request in another workflow.
          </p>
        </div>
        <InputSwitch checked={enabled} onChange={handleToggle} />
      </div>

      {enabled && (
        <div className='animate-in fade-in slide-in-from-top-1 duration-200'>
          <SubWorkflowPicker
            description='Fields with the same label are pre-filled from this request.'
            error={hasTarget ? undefined : 'Select the workflow to initiate'}
            value={nodeData.subWorkflowId}
            valueName={nodeData.subWorkflowName}
            required
            onChange={(option) => {
              updateNodeData('subWorkflowId', option?.id ?? 0)
              updateNodeData('subWorkflowName', option?.name ?? '')
            }}
          />
        </div>
      )}

      <div className='flex items-start justify-between gap-3 border-t border-gray-3 pt-3.5'>
        <div>
          <p className='text-13 font-medium text-gray-12'>
            Start a sub-workflow for each table row
          </p>
          <p className='mt-0.5 text-xs text-gray-10'>
            After this step's action, each table row that matches starts its own
            linked request. A row that already has one is skipped.
          </p>
        </div>
        <InputSwitch
          checked={Boolean(rowSub.enabled)}
          onChange={(checked) => setRowSub({ enabled: checked })}
        />
      </div>

      {rowSub.enabled && (
        <div className='animate-in fade-in slide-in-from-top-1 space-y-3 duration-200'>
          <SubWorkflowPicker
            description='Fields with the same label are filled from this request; the table gets only the matching row.'
            value={rowSub.subWorkflowId}
            valueName={rowSub.subWorkflowName}
            required
            error={
              isSubWorkflowIdSet(rowSub.subWorkflowId)
                ? undefined
                : 'Select the workflow to start'
            }
            onChange={(option) =>
              setRowSub({
                subWorkflowId: option?.id ?? 0,
                subWorkflowName: option?.name ?? '',
              })
            }
          />
          <InputSelect
            label='Table'
            options={tableOptions}
            placeholder='Select a table field'
            value={pick(tableOptions, rowSub.tableFieldId)}
            onChange={(o) =>
              setRowSub({
                conditionColumnId: '',
                keyColumnId: '',
                tableFieldId: o ? String(o.id) : '',
              })
            }
          />
          <div className='grid grid-cols-2 gap-2'>
            <InputSelect
              label='When column'
              options={columns}
              placeholder='Any row'
              value={pick(columns, rowSub.conditionColumnId)}
              clearable
              onChange={(o) =>
                setRowSub({ conditionColumnId: o ? String(o.id) : '' })
              }
            />
            <InputText
              label='Equals'
              placeholder='e.g. EDT-TECH'
              value={rowSub.conditionValue || ''}
              onChange={(v) => setRowSub({ conditionValue: v })}
            />
          </div>
          <InputSelect
            description='Tells rows apart so a row never starts two requests. Leave empty to use the row itself.'
            label='Row key column (optional)'
            options={columns}
            placeholder='The row itself'
            value={pick(columns, rowSub.keyColumnId)}
            clearable
            onChange={(o) => setRowSub({ keyColumnId: o ? String(o.id) : '' })}
          />
        </div>
      )}
    </div>
  )
}
