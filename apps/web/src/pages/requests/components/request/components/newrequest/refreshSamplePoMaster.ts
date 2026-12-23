import formApi from '@/api/form/form'
import { agentToolsApi } from '@/api/v6/agentTools'
import {
  getDataTable,
  listDataTableRows,
  updateDataTableRow,
} from '@/api/v6/dataTables'
import {
  apResultAgentSlug,
  apResultPoIsLive,
  apResultPoMasterFormId,
  apResultPoTableId,
  extractBlocks,
  isApResultAgentBlock,
} from '@/pages/requests/utils/workflow.utils'
import { isDeletedTable } from '@/pages/settings/components/tables/tableLinks'

/**
 * Quick Try samples without a printed PO date get their PO date from the
 * workflow's PO Master form. That date is fixed, so it drifts further from
 * the (always current) sample invoice date. Before such a sample is sent to
 * the AP agent, set the PO Date of its PO Master entry to invoice date - 30
 * days (invoice date = today - 2).
 *
 * The AP agent takes the PO date from PO Master even when the file prints one,
 * so every sample with a PO number is listed here.
 *
 * Safety: only the entries listed here are touched, and only when the PO
 * number AND a second field match (supplier or PO amount), with exactly one
 * matching entry. Only the PO Date column is written (the API updates only the
 * submitted columns). Anything unexpected = skip, never an error.
 */

type SamplePo = {
  /** PO amount from the sample's "PO Master Total", when printed. */
  amount?: number
  poNumber: string
  /** Supplier name as on the sample (compared without spaces/punctuation). */
  supplier: string
}

/** Quick Try samples and their PO Master entry, by sample file name. */
const SAMPLE_POS: Record<string, SamplePo> = {
  'inv-1.pdf': {
    amount: 5203.65,
    poNumber: 'PO-60001',
    supplier: 'Apex Industrial Components',
  },
  // These print a PO date ("Date Ordered"), but the AP agent still reads the
  // PO date from PO Master. Amount = the PO value (invoice total incl. tax).
  'inv-2.pdf': {
    amount: 1582,
    poNumber: 'PO-31001',
    supplier: 'Nexus Industrial Solutions',
  },
  'inv-3.pdf': {
    amount: 949.2,
    poNumber: 'PO-30005',
    supplier: 'Vertex Industrial Supply',
  },
  // Handwritten scan: prints the PO number but no PO date.
  'inv-4.pdf': {
    poNumber: 'PO-1045',
    supplier: 'Quantum Office Essentials',
  },
  'inv-5.pdf': {
    poNumber: 'PO-900001',
    supplier: 'Everest Industrial Supply',
  },
  'inv-6.pdf': {
    amount: 1582,
    poNumber: 'PO-30001',
    supplier: 'Pioneer Industrial Technologies',
  },
  'inv-7.pdf': {
    amount: 5203.65,
    poNumber: 'PO-50001',
    supplier: 'Everest Automation Supply',
  },
  'inv-8.pdf': {
    amount: 5203.65,
    poNumber: 'PO-50004',
    supplier: 'Sterling Industrial Distribution',
  },
  'inv-9.pdf': {
    poNumber: 'PO-70002',
    supplier: 'BluePeak Technology Distribution',
  },
  'inv-10.pdf': {
    amount: 5203.65,
    poNumber: 'PO-50003',
    supplier: 'Northstar Industrial Products',
  },
}

const INVOICE_DATE_OFFSET_DAYS = -2
const PO_BEFORE_INVOICE_DAYS = 30
const ENTRY_PAGE_SIZE = 5000

const PO_NUMBER_LABELS = [
  'ponumber',
  'pono',
  'ponum',
  'po',
  'purchaseorder',
  'purchaseordernumber',
  'purchaseorderno',
]
const SUPPLIER_LABELS = ['supplier', 'suppliername', 'vendor', 'vendorname']
const AMOUNT_LABELS = ['poamount', 'pototal', 'totalamount', 'amount', 'total']
const PO_DATE_LABELS = ['podate', 'purchaseorderdate', 'orderdate']

const compact = (value: unknown) =>
  String(value ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')

const parseObject = (value: unknown): Record<string, unknown> | null => {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>
  }
  if (typeof value !== 'string' || !value.trim().startsWith('{')) return null
  try {
    return JSON.parse(value)
  } catch {
    return null
  }
}

const listOf = (data: any): any[] => {
  if (Array.isArray(data)) return data
  if (!data || typeof data !== 'object') return []
  for (const key of ['entries', 'items', 'content', 'rows', 'data', 'value']) {
    const value = data[key]
    if (Array.isArray(value)) {
      return Array.isArray(value[0]?.value)
        ? value.flatMap((group: any) => group.value || [])
        : value
    }
    if (value && typeof value === 'object') {
      const nested = listOf(value)
      if (nested.length) return nested
    }
  }
  return []
}

const toAmount = (value: unknown) => {
  const n = Number(String(value ?? '').replace(/[^0-9.-]/g, ''))
  return Number.isFinite(n) && String(value ?? '').trim() !== '' ? n : null
}

/** today + days as YYYY-MM-DD in local time. */
const localIsoDate = (days: number) => {
  const now = new Date()
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + days)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

const samplePoDate = () =>
  localIsoDate(INVOICE_DATE_OFFSET_DAYS - PO_BEFORE_INVOICE_DAYS)

/**
 * A second field must match too: the supplier, or the PO amount (some samples
 * deliberately differ from the master on the supplier).
 */
const isSampleRow = (sample: SamplePo, supplier: unknown, total: unknown) => {
  const amount = toAmount(total)
  return (
    compact(supplier).includes(compact(sample.supplier)) ||
    (sample.amount !== undefined &&
      amount !== null &&
      Math.abs(amount - sample.amount) <= 0.01)
  )
}

/** The workflow's internal PO Master form (id or name), or null. */
const poMasterOf = (workflow: any): { id?: string; name?: string } | null => {
  const blocks = extractBlocks(workflow)
  // An AP Invoice agent step: its PO master is the form chosen under "Master data".
  const agentBlock = blocks.find(isApResultAgentBlock)
  if (agentBlock) {
    // A table is not a form: never fall back to a form that happens to be named "PO Master".
    if (apResultPoTableId(agentBlock) || apResultPoIsLive(agentBlock))
      return null
    const id = apResultPoMasterFormId(agentBlock)
    return id ? { id } : { name: 'PO Master' }
  }
  const block = blocks.find(
    (b: any) =>
      b?.type === 'AP_AGENT' ||
      b?.type === 'ap_agent' ||
      b?.toolType === 'ap_agent' ||
      b?.data?.toolType === 'ap_agent',
  )
  // Settings not available (e.g. the workflow came back without its designer
  // JSON): use the standard "PO Master" form.
  if (!block) return { name: 'PO Master' }
  const ap =
    block.settings?.apAgent ||
    block.data?.apAgent ||
    block.data ||
    block.settings ||
    {}
  const source = String(
    ap.poMasterSourceType || ap.poMasterType || ap.poMaster?.sourceType || '',
  ).toLowerCase()
  if (source && source !== 'internal') return null // QuickBooks / SAP

  const raw = ap.poMaster
  if (!raw) return { name: 'PO Master' }
  if (typeof raw === 'string') return { name: raw }
  const id = String(raw.id || raw.formId || raw.value || '')
  const name = String(raw.name || raw.label || '')
  if (/^(qb_|sap_)/i.test(id) || /quickbooks|sap/i.test(name)) return null
  return { id: id || undefined, name: name || undefined }
}

/** Resolves the PO Master form id, by id when it is a form, else by name. */
const resolveFormId = async (master: { id?: string; name?: string }) => {
  const { data, error } = await formApi.listAllForms(1, 500, '', [])
  // A failed lookup is not "no such form": the caller must not report a missing PO source for it.
  if (error) throw new Error(String(error))
  const forms = listOf(data)
  const byId = master.id && forms.find((f) => String(f?.id) === master.id)
  if (byId) return String(byId.id)
  const wanted = compact(master.name || 'PO Master')
  const byName = forms.filter((f) => compact(f?.name) === wanted)
  return byName.length === 1 ? String(byName[0].id) : null
}

const poTableIdOf = (workflow: unknown) =>
  apResultPoTableId(extractBlocks(workflow).find(isApResultAgentBlock))

/**
 * Whether the AP Invoice step's agent has a switched-on connected-system tool (QuickBooks) with a connection for its PO
 * master. False when there is no such agent or its tools cannot be read.
 */
export const agentReadsPoMasterLive = async (
  workflow: unknown,
): Promise<boolean> => {
  const slug = apResultAgentSlug(
    extractBlocks(workflow).find(isApResultAgentBlock),
  )
  if (!slug) return false
  try {
    const { connected } = await agentToolsApi.get(slug)
    return (connected ?? []).some(
      (tool) =>
        tool.master === 'po_master' &&
        tool.enabled !== false &&
        Boolean(tool.connection_id),
    )
  } catch {
    return false
  }
}

/** Where the workflow's purchase orders are: a master form, or a table of Settings > Tables. */
export type PoMasterPlace =
  | { formId: string; isMissing?: false; tableId?: undefined }
  | { formId?: undefined; isMissing?: false; tableId: string }
  /** Nothing is linked: no PO table, no QuickBooks and no PO Master form. */
  | { formId?: undefined; isMissing: true; tableId?: undefined }

/**
 * The workflow's PO Master (form or table) and whether it has no entries yet, so an invoice cannot be matched. An AP
 * Invoice step with nothing linked (the setup's "Skip for now") counts as empty and missing. Null when there is nothing
 * to check (QuickBooks / SAP master, a chosen form that is not found) or the check fails: callers then never block on it.
 */
export const checkPoMasterEmpty = async (
  workflow: any,
): Promise<(PoMasterPlace & { isEmpty: boolean }) | null> => {
  try {
    // The agent reads its PO master live (a QuickBooks tool with a connection): that wins over the step's form or
    // table in a run, so there is nothing to set up here.
    if (await agentReadsPoMasterLive(workflow)) return null
    const tableId = poTableIdOf(workflow)
    if (tableId) {
      try {
        const { rowCount } = await getDataTable(tableId)
        return { isEmpty: rowCount === 0, tableId }
      } catch {
        // A deleted table the step still names is the same as nothing linked.
        return (await isDeletedTable(tableId))
          ? { isEmpty: true, isMissing: true }
          : null
      }
    }
    const master = poMasterOf(workflow)
    if (!master) return null
    const formId = await resolveFormId(master)
    if (!formId) {
      const agentBlock = extractBlocks(workflow).find(isApResultAgentBlock)
      // The step names no source at all (a chosen form that was not found has an id).
      return agentBlock && !master.id
        ? { isEmpty: true, isMissing: true }
        : null
    }
    const { data, error } = await formApi.getFormEntries(formId, 1, 1, false)
    if (error) return null
    return { formId, isEmpty: listOf(data).length === 0 }
  } catch {
    return null
  }
}

/** refreshSamplePoMasterDate for a PO master kept in a table. */
const refreshTableRowDate = async (tableId: string, sample: SamplePo) => {
  const [{ columns }, { items }] = await Promise.all([
    getDataTable(tableId),
    listDataTableRows(tableId, {
      page: 1,
      pageSize: 100,
      search: sample.poNumber,
    }),
  ])
  const keyOf = (labels: string[]) =>
    columns.find((c) => labels.includes(compact(c.label)))?.key ?? ''
  const dateKey = keyOf(PO_DATE_LABELS)
  const matches = items.filter(
    ({ values }) =>
      compact(values[keyOf(PO_NUMBER_LABELS)]) === compact(sample.poNumber) &&
      isSampleRow(
        sample,
        values[keyOf(SUPPLIER_LABELS)],
        values[keyOf(AMOUNT_LABELS)],
      ),
  )
  if (!dateKey || matches.length !== 1) return false
  const [row] = matches
  // Saving a row replaces all its values.
  await updateDataTableRow(tableId, row.id, {
    ...row.values,
    [dateKey]: samplePoDate(),
  })
  return true
}

/**
 * Sets the PO Date of the sample's PO Master entry. Never throws; returns
 * true only when an entry was updated.
 */
export const refreshSamplePoMasterDate = async (
  workflow: any,
  sampleFileName: string,
): Promise<boolean> => {
  const sample = SAMPLE_POS[sampleFileName]
  if (!sample) return false
  try {
    const tableId = poTableIdOf(workflow)
    if (tableId) return await refreshTableRowDate(tableId, sample)
    const master = poMasterOf(workflow)
    if (!master) return false
    const formId = await resolveFormId(master)
    if (!formId) return false

    const [definition, entriesRes] = await Promise.all([
      formApi.getFormDataById(formId),
      formApi.getFormEntries(formId, 1, ENTRY_PAGE_SIZE, false),
    ])
    const formJson = parseObject(
      definition.data?.formJson || definition.data?._json,
    ) as { panels?: { fields?: any[] }[] } | null
    const fields = (formJson?.panels || []).flatMap((p) => p.fields || [])
    const labelById = new Map<string, string>()
    fields.forEach((field: any) => {
      const label = compact(field?.label || field?.name)
      ;[field?.id, field?.jsonId].forEach((id) => {
        if (id && label) labelById.set(String(id), label)
      })
    })
    const poDateField = fields.find((f: any) =>
      PO_DATE_LABELS.includes(compact(f?.label || f?.name)),
    )

    // Every entry whose PO number, supplier (and amount, when known) match.
    const matches = listOf(entriesRes.data).flatMap((entry: any) => {
      const values = new Map<string, { key: string; value: unknown }>()
      const flat: Record<string, unknown> = {}
      Object.values(entry).forEach((v) => Object.assign(flat, parseObject(v)))
      Object.entries({ ...flat, ...entry }).forEach(([key, value]) => {
        if (value === null || typeof value === 'object') return
        const label = labelById.get(key) || compact(key)
        if (!values.has(label)) values.set(label, { key, value })
      })
      const cell = (labels: string[]) =>
        labels.map((l) => values.get(l)).find(Boolean)

      const po = cell(PO_NUMBER_LABELS)
      if (!po || compact(po.value) !== compact(sample.poNumber)) return []
      const supplier = cell(SUPPLIER_LABELS)?.value
      if (!isSampleRow(sample, supplier, cell(AMOUNT_LABELS)?.value)) return []
      const id = String(
        entry.itemId ?? entry.item_id ?? entry.entryId ?? entry.id ?? '',
      )
      const dateKey =
        cell(PO_DATE_LABELS)?.key ||
        poDateField?.label ||
        poDateField?.name ||
        null
      return /^[0-9a-f-]{36}$/i.test(id) && dateKey ? [{ dateKey, id }] : []
    })

    // Exactly one matching entry, or nothing is changed.
    if (matches.length !== 1) return false
    const { dateKey, id } = matches[0]
    const res = await formApi.saveFormEntry(formId, id, {
      fields: { [dateKey]: samplePoDate() },
    })
    return !res?.error
  } catch (error) {
    console.warn('Could not refresh sample PO date', error)
    return false
  }
}
