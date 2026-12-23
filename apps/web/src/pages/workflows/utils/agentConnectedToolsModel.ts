import type {
  ConnectedActionHelp,
  ConnectedSystemHelp,
  ConnectedTool,
  ConnectionHelp,
} from '@/api/v6/agentTools'

/**
 * Pure helpers of the connected-system tool form (the agent reads a master, such as its PO master, live from QuickBooks).
 * The server stays the judge: it also checks that the connection is one of the account's, of the tool's system.
 */

/** The icon of a system, as the rest of the app draws it (Settings > Tables). Unknown systems get a plug. */
export const systemIcon = (code: string): string =>
  ({
    ORACLE: 'logos:oracle',
    QUICKBOOKS: 'logos:quickbooks',
    SAP: 'logos:sap',
    XERO: 'logos:xero',
  })[code.toUpperCase()] ?? 'lucide:plug'

/** Systems that are planned but cannot be read yet: shown greyed out so people know they are coming. */
export const COMING_SYSTEMS: Array<{ code: string; name: string }> = [
  { code: 'SAP', name: 'SAP' },
  { code: 'XERO', name: 'Xero' },
  { code: 'ORACLE', name: 'Oracle' },
]

/** A tool name the server accepts (lowercase, digits, underscores, 2 to 40 characters), from the system and the master. */
export const connectedToolName = (system: string, master: string): string =>
  `${system}_${master}`
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^[^a-z]+/, '')
    .slice(0, 40) || 'connected_tool'

/** Whether an action can fill this master: "Find purchase order" fills only the PO master. */
export const actionFits = (
  action: ConnectedActionHelp,
  master: string,
): boolean => !action.masters?.length || action.masters.includes(master)

/**
 * What a system can do for one master (the master is chosen first): the PO master gets "Find purchase order"; a master no action
 * of the system fills (e.g. the vendor master in QuickBooks today) gets none.
 */
export const actionsForMaster = (
  system: ConnectedSystemHelp | undefined,
  master: string,
): ConnectedActionHelp[] =>
  (system?.actions ?? []).filter((a) => actionFits(a, master))

/** The masters a system can fill, in the agent's order with the PO master first (QuickBooks: PO master, vendor master). */
export const fillableMasters = (
  system: ConnectedSystemHelp | undefined,
  masters: string[],
): string[] => {
  const fillable = masters.filter((m) => actionsForMaster(system, m).length)
  return [
    ...fillable.filter((m) => m === 'po_master'),
    ...fillable.filter((m) => m !== 'po_master'),
  ]
}

/** What one Save of the form does: tools to save (under their saved name) and tools to delete. */
export interface ConnectedPlan {
  removes: string[]
  saves: Array<{ originalName: string; tool: ConnectedTool }>
}

/**
 * The form ticks masters of one system ("Read from QuickBooks: PO master, Vendor master") and one connection. Each ticked
 * master is one saved tool (an existing one keeps its name and is switched on); a master that was saved for this system and
 * is no longer ticked is deleted. Tools of other systems are left alone.
 */
export const planConnectedSave = ({
  connectionId,
  existing,
  system,
  ticked,
}: {
  connectionId?: null | string
  existing: ConnectedTool[]
  system: ConnectedSystemHelp
  ticked: string[]
}): ConnectedPlan => {
  const mine = existing.filter((t) => t.system === system.code)
  const saves = ticked.flatMap((master) => {
    const fits = actionsForMaster(system, master)
    if (!fits.length) return []
    const old = mine.find((t) => t.master === master)
    const action = fits.some((a) => a.action === old?.action)
      ? (old?.action ?? fits[0].action)
      : fits[0].action
    const name = old?.name ?? connectedToolName(system.code, master)
    return [
      {
        originalName: name,
        tool: {
          ...old,
          action,
          connection_id: connectionId || null,
          enabled: true,
          master,
          name,
          system: system.code,
        },
      },
    ]
  })
  const removes = mine
    .filter((t) => !ticked.includes(t.master))
    .map((t) => t.name)
  return { removes, saves }
}

/** The example a test box shows for a key field. */
export const keyFieldExample = (keyField: string): string =>
  /vendor name|supplier/i.test(keyField) ? 'Hicks Hardware' : '1001'

/** A new tool for the first system, its first action, the first master and the first signed-in connection. */
export const newConnectedTool = (
  systems: ConnectedSystemHelp[],
  masters: string[],
  connections: ConnectionHelp[],
): ConnectedTool => {
  const system = systems[0]?.code ?? 'QUICKBOOKS'
  // The first master the system can fill, the PO master first.
  const fillable = masters.filter(
    (m) => actionsForMaster(systems[0], m).length > 0,
  )
  const master = fillable.includes('po_master')
    ? 'po_master'
    : (fillable[0] ?? masters[0] ?? 'po_master')
  const ofSystem = connections.filter((c) => c.system === system)
  return {
    action: actionsForMaster(systems[0], master)[0]?.action ?? '',
    connection_id: (ofSystem.find((c) => c.connected) ?? ofSystem[0])?.id,
    enabled: true,
    master,
    name: connectedToolName(system, master),
    system,
  }
}

export const systemName = (
  systems: ConnectedSystemHelp[] | undefined,
  code: string,
): string => systems?.find((s) => s.code === code)?.name ?? code

export const actionLabel = (
  systems: ConnectedSystemHelp[] | undefined,
  tool: ConnectedTool,
): string =>
  systems
    ?.find((s) => s.code === tool.system)
    ?.actions.find((a) => a.action === tool.action)?.label ?? tool.action

/** The order the tester shows a found record's fields in; anything else follows. */
export const RECORD_FIELDS = [
  'PO Number',
  'Supplier',
  'Vendor Name',
  'Vendor Code',
  'Tax ID',
  'Address',
  'Status',
  'PO Date',
  'PO Amount',
  'Currency',
  'PO Status',
]

export const recordRows = (
  record: Record<string, unknown>,
): Array<[string, string]> => {
  const keys = [
    ...RECORD_FIELDS.filter((k) => k in record),
    ...Object.keys(record).filter(
      (k) => !RECORD_FIELDS.includes(k) && k !== 'lines',
    ),
  ]
  return keys.map((k) => [k, record[k] == null ? '' : String(record[k])])
}
