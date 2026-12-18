import formApi from '@/api/form/form'
import poMasterUrl from '@/assets/PO Master.xlsx?url'
import { importPoWorkbook } from '@/pages/dashboard/workflows/accounts-payable/utils/poMasterTable'
import type { PoMasterPlace } from './refreshSamplePoMaster'

/**
 * Sandbox only: loads the bundled demo PO master (the same file the AP setup's "Use demo data" loads) into an empty
 * PO master (form or table), for a setup that chose "Skip for now". The Quick Try sample invoices match these entries.
 * Returns an error text, or ''.
 */
export const loadDemoPoMaster = async (
  master: PoMasterPlace,
): Promise<string> => {
  try {
    const res = await fetch(poMasterUrl)
    if (!res.ok) return `Could not read the demo PO data (${res.status})`
    const file = new File([await res.blob()], 'PO Master.xlsx', {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    })
    if (master.tableId) {
      await importPoWorkbook(master.tableId, file, 'APPEND')
      return ''
    }
    const upload = await formApi.uploadMasterFile({
      file,
      formId: master.formId ?? '',
      instanceId: '',
      workflowId: '',
    })
    return upload.error ? String(upload.error) : ''
  } catch (e) {
    return e instanceof Error ? e.message : String(e)
  }
}
