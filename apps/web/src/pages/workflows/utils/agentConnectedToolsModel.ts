import type {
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

/** A new tool for the first system, its first action, the first master and the first signed-in connection. */
export const newConnectedTool = (
  systems: ConnectedSystemHelp[],
  masters: string[],
  connections: ConnectionHelp[],
): ConnectedTool => {
  const system = systems[0]?.code ?? 'QUICKBOOKS'
  const master = masters.includes('po_master')
    ? 'po_master'
    : (masters[0] ?? 'po_master')
  const ofSystem = connections.filter((c) => c.system === system)
  return {
    action: systems[0]?.actions[0]?.action ?? 'find_purchase_order',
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
  'Vendor Code',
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
