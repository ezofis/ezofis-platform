import * as XLSX from 'xlsx'
import workflowsApiV6 from '@/api/v6/workflows'
import {
  createPoMasterTable,
  findTableByName,
  poTableColumns,
  poWorkbookToCsv,
} from '@/pages/dashboard/workflows/accounts-payable/utils/poMasterTable'
import {
  apResultPoTableId,
  isApResultAgentBlock,
} from '@/pages/requests/utils/workflow.utils'
import { isDeletedTable } from '@/pages/settings/components/tables/tableLinks'
import { tableSource } from '@/pages/workflows/utils/agentMasters'
import {
  type AgentNodeSettings,
  setRecordSource,
} from '@/pages/workflows/utils/agentNode'

const setupPoMaster = async () => {
  const { default: payloads } =
    await import('@/pages/dashboard/workflows/accounts-payable/constants/apSetupPayloads.json')
  return payloads.masterFormPayload
}

/** Why the file cannot fill a new PO table, or ''. Checked first, so a wrong file creates and links nothing. */
export const checkPoFile = async (file: File): Promise<string> => {
  try {
    const columns = poTableColumns(await setupPoMaster())
    const workbook = XLSX.read(await file.arrayBuffer(), { type: 'array' })
    poWorkbookToCsv(workbook, columns)
    return ''
  } catch (e) {
    return e instanceof Error ? e.message : String(e)
  }
}

type LinkedPoTable =
  | { error: string }
  | { error?: undefined; tableId: string; workflowJson: object }

/**
 * For a setup that chose "Skip for now": makes the PO master table (or reuses one of that name), chooses it on the
 * workflow's AP agent step and saves the workflow. A table the step already reads is left in place.
 */
export const linkPoTable = async (
  workflowId: string,
  /** A name the person chose because the usual one is taken: a new table is made under it. */
  newName?: string,
): Promise<LinkedPoTable> => {
  try {
    const { data, error } = await workflowsApiV6.getWorkflowById(workflowId, {
      skipCancellation: true,
    })
    if (error || !data) return { error: String(error) }
    const workflowJson =
      typeof data.workflowJson === 'string'
        ? JSON.parse(data.workflowJson)
        : data.workflowJson
    const block = workflowJson?.blocks?.find(isApResultAgentBlock)
    if (!block?.settings?.agentNode)
      return { error: 'This workflow has no AP agent step' }

    const linked = apResultPoTableId(block)
    if (linked && !(await isDeletedTable(linked)))
      return { tableId: linked, workflowJson }

    const master = await setupPoMaster()
    const name = newName || master.settings.general.name
    const existing = newName ? undefined : await findTableByName(name)
    const tableId =
      existing?.id ?? (await createPoMasterTable(name, poTableColumns(master)))

    block.settings.agentNode = setRecordSource(
      block.settings.agentNode as AgentNodeSettings,
      'po_master',
      tableSource(tableId),
    )
    const saved = await workflowsApiV6.updateWorkflow(workflowId, {
      description: (data as { description?: string }).description ?? '',
      name: data.name ?? workflowJson.settings?.general?.name,
      workflowJson,
    })
    if (saved.error) return { error: String(saved.error) }
    return { tableId, workflowJson }
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) }
  }
}
