import { describe, expect, it } from 'vitest'
import * as XLSX from 'xlsx'
import { extractHeadersAndData } from '../components/setup/components/steps/step-two/utils/fileParser'
import {
  buildPoMasterTemplateRows,
  buildPoMasterTemplateWorkbook,
} from './poMasterTemplate'

describe('PO master template', () => {
  const { fields, lineItems } = buildPoMasterTemplateRows()

  it('uses the same column names the import reads', () => {
    expect(fields[0]).toEqual([
      'PO Number',
      'Supplier',
      'Supplier Address',
      'Ship To Address',
      'PO Date',
      'Terms',
      'Buyer',
      'PO Amount',
      'Currency',
    ])
    expect(lineItems[0][0]).toBe('PO Number')
    expect(lineItems[0]).toContain('Line')
    expect(lineItems[0]).toContain('Part Number')
    expect(lineItems[0]).toContain('Quantity')
  })

  it('has example rows with every required header filled', () => {
    for (const row of fields.slice(1)) {
      expect(row).toHaveLength(fields[0].length)
      // PO Number, Supplier, Supplier Address, Ship To Address, PO Date and PO Amount are required.
      for (const index of [0, 1, 2, 3, 4, 7]) expect(row[index]).not.toBe('')
    }
  })

  it('is read by the setup file parser: both sheets, every column and the example rows', async () => {
    const data = XLSX.write(buildPoMasterTemplateWorkbook(), {
      bookType: 'xlsx',
      type: 'array',
    })
    const file = new File([data], 'PO Master Template.xlsx')
    const parsed = await extractHeadersAndData(file)
    expect(parsed.headers).toEqual(fields[0])
    expect(parsed.rowCount).toBe(2)
    expect(parsed.lineItemHeaders).toEqual(lineItems[0])
    expect(parsed.lineItemRows).toHaveLength(3)
  })

  it('has line items that belong to an example PO and add up to its amount', () => {
    const poNumber = fields[0].indexOf('PO Number')
    const amount = fields[0].indexOf('PO Amount')
    const lineNumber = lineItems[0].indexOf('PO Number')
    const extended = lineItems[0].indexOf('Extended')
    for (const po of fields.slice(1)) {
      const lines = lineItems
        .slice(1)
        .filter((line) => line[lineNumber] === po[poNumber])
      expect(lines.length).toBeGreaterThan(0)
      const total = lines.reduce((sum, line) => sum + Number(line[extended]), 0)
      expect(total).toBe(Number(po[amount]))
    }
  })
})
