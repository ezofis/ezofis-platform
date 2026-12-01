import * as XLSX from 'xlsx'
import { LINE_ITEM_TEMPLATE_COLUMNS } from '@/pages/requests/components/request/components/newrequest/poFlow/utils/lineItemSchema'
import { SYSTEM_TEMPLATE_COLUMNS } from '@/pages/requests/components/request/components/newrequest/poFlow/utils/templateSchema'

/*
 * A sample PO master workbook for customers who have no file yet: the same two sheets and column names the import
 * reads ("Fields" for the PO header, "PO Line Item" for its lines), with a few obviously fake example rows. Built from
 * the column definitions the import uses, so the template cannot drift from them (and it carries no demo data).
 */

type Row = Record<string, number | string>

const EXAMPLE_POS: Row[] = [
  {
    'Buyer': 'Jane Doe',
    'Currency': 'USD',
    'PO Amount': 1250,
    'PO Date': '2026-01-15',
    'PO Number': 'PO-1001',
    'Ship To Address': '45 Warehouse Road, Springfield',
    'Supplier': 'Example Supplies Ltd',
    'Supplier Address': '12 Sample Street, Springfield',
    'Terms': 'Net 30',
  },
  {
    'Buyer': 'John Smith',
    'Currency': 'USD',
    'PO Amount': 480,
    'PO Date': '2026-01-20',
    'PO Number': 'PO-1002',
    'Ship To Address': '45 Warehouse Road, Springfield',
    'Supplier': 'Sample Parts Co',
    'Supplier Address': '98 Demo Avenue, Springfield',
    'Terms': 'Net 45',
  },
]

const EXAMPLE_LINES: Row[] = [
  {
    'Description': 'Sample item A',
    'Extended': 1000,
    'Line': 1,
    'Part Number': 'PART-001',
    'PO Number': 'PO-1001',
    'Quantity': 10,
    'Unit Cost': 100,
    'UOM': 'EA',
  },
  {
    'Description': 'Sample item B',
    'Extended': 250,
    'Line': 2,
    'Part Number': 'PART-002',
    'PO Number': 'PO-1001',
    'Quantity': 5,
    'Unit Cost': 50,
    'UOM': 'EA',
  },
  {
    'Description': 'Sample item C',
    'Extended': 480,
    'Line': 1,
    'Part Number': 'PART-003',
    'PO Number': 'PO-1002',
    'Quantity': 4,
    'Unit Cost': 120,
    'UOM': 'EA',
  },
]

const toSheetRows = (columns: readonly { key: string }[], rows: Row[]) => {
  // Column keys are trimmed ("Line " is stored with a trailing space in the schema).
  const headers = columns.map((c) => c.key.trim())
  return [headers, ...rows.map((row) => headers.map((h) => row[h] ?? ''))]
}

/** The two sheets as rows (header row first), for the workbook and for tests. */
export const buildPoMasterTemplateRows = () => ({
  fields: toSheetRows(SYSTEM_TEMPLATE_COLUMNS, EXAMPLE_POS),
  lineItems: toSheetRows(LINE_ITEM_TEMPLATE_COLUMNS, EXAMPLE_LINES),
})

/** The template as a workbook with its two sheets. */
export const buildPoMasterTemplateWorkbook = () => {
  const { fields, lineItems } = buildPoMasterTemplateRows()
  const workbook = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(
    workbook,
    XLSX.utils.aoa_to_sheet(fields),
    'Fields',
  )
  XLSX.utils.book_append_sheet(
    workbook,
    XLSX.utils.aoa_to_sheet(lineItems),
    'PO Line Item',
  )
  return workbook
}

/** Downloads "PO Master Template.xlsx" in the browser. */
export const downloadPoMasterTemplate = () => {
  XLSX.writeFile(buildPoMasterTemplateWorkbook(), 'PO Master Template.xlsx')
}
