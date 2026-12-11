import type { Option } from '@/types/option'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputSwitch from '@/components/base/inputs/InputSwitch'
import InputText from '@/components/base/inputs/InputText'
import { isSubWorkflowIdSet } from '@/features/sub-workflow/utils/blockSettings'
import SubWorkflowPicker from '../common/SubWorkflowPicker'

/** A form field that can start a sub-workflow; a table also lists its columns. */
export type SourceFieldOption = Option & { columns: Option[]; isTable: boolean }

interface Props {
  nodeData: Record<string, any>
  sourceFieldOptions?: SourceFieldOption[]
  updateNodeData: (key: string, value: any) => void
}

// V5 "Workflow Initiator": lets the user working this step start a request
// in another workflow, linked to the current one as a sub-process. Saved on
// the block as `workflowInitiator` + `subWorkflowId`; export clears both
// when the switch is off or no workflow is picked.
export default function WorkflowInitiatorTab({
  nodeData,
  sourceFieldOptions = [],
  updateNodeData,
}: Props) {
  const enabled = Boolean(nodeData.workflowInitiator)
  const hasTarget = isSubWorkflowIdSet(nodeData.subWorkflowId)

  // "Start a sub-workflow from a field": run by the API after this step's
  // action (and at start for the first step). A table starts one sub-request
  // per matching row; any other field starts one per request once its value
  // matches. Saved as `rowSubWorkflow.fieldId` (older: `tableFieldId`).
  const rowSub: Record<string, any> = nodeData.rowSubWorkflow || {}
  const setRowSub = (patch: Record<string, any>) =>
    updateNodeData('rowSubWorkflow', { ...rowSub, ...patch })
  const sourceFieldId = rowSub.fieldId || rowSub.tableFieldId || ''
  const sourceField = sourceFieldOptions.find(
    (o) => String(o.id) === String(sourceFieldId),
  )
  const isTable = Boolean(sourceField?.isTable)
  const columns = sourceField?.columns || []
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
            Start a sub-workflow from a field
          </p>
          <p className='mt-0.5 text-xs text-gray-10'>
            After this step's action, a field's value starts a linked request.
            For a table, each matching row starts its own; one already started
            is skipped.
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
            description='Pick any field. A table checks each row; other fields check their own value.'
            label='Field'
            options={sourceFieldOptions}
            placeholder='Search fields...'
            value={sourceField || null}
            searchable
            onChange={(o) =>
              setRowSub({
                conditionColumnId: '',
                fieldId: o ? String(o.id) : '',
                keyColumnId: '',
                tableFieldId: '',
              })
            }
          />
          <div className='grid grid-cols-2 gap-2'>
            {isTable && (
              <InputSelect
                label='When column'
                options={columns}
                placeholder='Any row'
                value={pick(columns, rowSub.conditionColumnId)}
                clearable
                searchable
                onChange={(o) =>
                  setRowSub({ conditionColumnId: o ? String(o.id) : '' })
                }
              />
            )}
            <InputText
              className={isTable ? undefined : 'col-span-2'}
              description='Leave empty to start whenever it has a value.'
              label={isTable ? 'Equals' : 'When the field equals'}
              placeholder='e.g. EDT-TECH'
              value={rowSub.conditionValue || ''}
              onChange={(v) => setRowSub({ conditionValue: v })}
            />
          </div>
          {isTable && (
            <InputSelect
              description='Tells rows apart so a row never starts two requests. Leave empty to use the row itself.'
              label='Row key column (optional)'
              options={columns}
              placeholder='The row itself'
              value={pick(columns, rowSub.keyColumnId)}
              clearable
              searchable
              onChange={(o) =>
                setRowSub({ keyColumnId: o ? String(o.id) : '' })
              }
            />
          )}
          {sourceField && !isTable && (
            <p className='text-xs text-gray-10'>
              Starts one linked request per request, the first time the field
              matches.
            </p>
          )}
        </div>
      )}
    </div>
  )
}
