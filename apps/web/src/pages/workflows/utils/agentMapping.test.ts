import { describe, expect, it } from 'vitest'
import type { FormSchema, FormSchemaField } from '@/api/v6/agentMappingEditor'
import {
  checkEntry,
  flattenOutput,
  matchColumns,
  missingControls,
  suggestEntries,
  unmappedRequired,
  withAgentExtras,
} from './agentMapping'

const field = (
  o: Partial<FormSchemaField> & { controlJsonId: string; label: string },
): FormSchemaField => ({
  computed: false,
  kind: 'field',
  optionsSource: 'none',
  required: false,
  type: 'SHORT_TEXT',
  valueType: 'text',
  ...o,
})

const form: FormSchema = {
  agentFields: [
    {
      description: '',
      label: 'Confidence',
      path: 'confidence',
      valueType: 'number',
    },
  ],
  fields: [
    field({ controlJsonId: 'c_vendor', label: 'Vendor', required: true }),
    field({ controlJsonId: 'c_amount', label: 'Amount', valueType: 'number' }),
    field({
      controlJsonId: 'c_category',
      label: 'Category',
      options: ['Hardware', 'Software'],
      optionsSource: 'list',
      valueType: 'choice',
    }),
    field({
      computed: true,
      controlJsonId: 'c_total',
      label: 'Total',
      valueType: 'number',
    }),
    field({
      columns: [
        {
          columnJsonId: 'k_name',
          computed: false,
          label: 'Item',
          optionsSource: 'none',
          type: 'SHORT_TEXT',
          valueType: 'text',
        },
        {
          columnJsonId: 'k_qty',
          computed: false,
          label: 'Qty',
          optionsSource: 'none',
          type: 'NUMBER',
          valueType: 'number',
        },
        {
          columnJsonId: 'k_sub',
          computed: true,
          label: 'Subtotal',
          optionsSource: 'none',
          type: 'CALCULATED',
          valueType: 'number',
        },
      ],
      controlJsonId: 'c_items',
      kind: 'table',
      label: 'Items',
      valueType: 'table',
    }),
  ],
  formId: 'f1',
}

const outputSchema = {
  properties: {
    amount: { type: 'string' },
    category: { enum: ['Hardware', 'Furniture'], type: 'string' },
    header: { properties: { vendor: { type: 'string' } }, type: 'object' },
    items: {
      items: {
        properties: {
          name: { type: 'string' },
          qty: { type: 'number' },
          subtotal: { type: 'number' },
        },
        type: 'object',
      },
      type: 'array',
    },
    quotes: {
      items: {
        properties: {
          lines: {
            items: { properties: { sku: { type: 'string' } }, type: 'object' },
            type: 'array',
          },
          total: { type: 'number' },
        },
        type: 'object',
      },
      maxItems: 2,
      type: 'array',
    },
  },
  type: 'object',
}

describe('flattenOutput', () => {
  const outputs = flattenOutput(outputSchema)
  it('walks objects, tables and indexed groups', () => {
    expect(outputs.map((o) => o.path)).toEqual([
      'amount',
      'category',
      'header.vendor',
      'items',
      'quotes[0].lines',
      'quotes[0].total',
      'quotes[1].lines',
      'quotes[1].total',
    ])
    expect(
      outputs.find((o) => o.path === 'items')?.columns?.map((c) => c.path),
    ).toEqual(['name', 'qty', 'subtotal'])
    expect(outputs.find((o) => o.path === 'quotes[1].total')?.group).toBe(
      'Quotes 2',
    )
  })
  it('adds agent extras once', () => {
    expect(withAgentExtras(outputs, form.agentFields).at(-1)).toMatchObject({
      extra: true,
      path: 'confidence',
    })
    expect(
      withAgentExtras(
        [...outputs, { ...outputs[0], path: 'confidence' }],
        form.agentFields,
      ).filter((o) => o.path === 'confidence'),
    ).toHaveLength(1)
  })
})

describe('matching', () => {
  const outputs = flattenOutput(outputSchema)
  it('matches by name and skips calculated controls, type misfits and tables without columns', () => {
    const found = suggestEntries(outputs, form, [])
    expect(found.map((e) => [e.path, e.controlJsonId])).toEqual([
      ['category', 'c_category'],
      ['header.vendor', 'c_vendor'],
      ['items', 'c_items'],
    ])
    // 'name' has no column called Name or Item to match; subtotal is calculated and never matched
    expect(found[2].columns).toEqual([{ columnJsonId: 'k_qty', path: 'qty' }])
  })
  it('never changes or repeats existing rows', () => {
    const existing = [
      {
        controlJsonId: 'c_vendor',
        kind: 'field' as const,
        path: 'header.vendor',
      },
    ]
    expect(
      suggestEntries(outputs, form, existing).some(
        (e) => e.controlJsonId === 'c_vendor',
      ),
    ).toBe(false)
  })
  it('matches table columns by name', () => {
    const items = outputs.find((o) => o.path === 'items')!
    expect(
      matchColumns(items, form.fields[4], [
        { columnJsonId: 'k_name', path: 'name' },
      ]),
    ).toEqual([{ columnJsonId: 'k_qty', path: 'qty' }])
  })
})

describe('checkEntry', () => {
  const outputs = flattenOutput(outputSchema)
  const run = (entry: Parameters<typeof checkEntry>[0], all = [entry]) =>
    checkEntry(entry, all.indexOf(entry), all, outputs, form, true)
  it('flags unknown control, unknown output, calculated and type mismatch', () => {
    expect(
      run({ controlJsonId: 'ghost', kind: 'field', path: 'amount' })[0].message,
    ).toMatch(/no longer on the form/)
    expect(
      run({ controlJsonId: 'c_vendor', kind: 'field', path: 'gone' })[0],
    ).toMatchObject({ severity: 'error' })
    expect(
      run({ controlJsonId: 'c_total', kind: 'field', path: 'amount' })[0]
        .message,
    ).toMatch(/calculates/)
    expect(
      run({ controlJsonId: 'c_amount', kind: 'field', path: 'amount' })
        .map((i) => i.message)
        .join(),
    ).toMatch(/expects a number/)
  })
  it('flags options the form lacks, duplicates and value-to-table', () => {
    expect(
      run({ controlJsonId: 'c_category', kind: 'field', path: 'category' })[0]
        .message,
    ).toMatch(/Furniture/)
    const a = {
      controlJsonId: 'c_vendor',
      kind: 'field' as const,
      path: 'header.vendor',
    }
    const b = {
      controlJsonId: 'c_vendor',
      kind: 'field' as const,
      path: 'amount',
    }
    expect(run(b, [a, b]).some((i) => /already fills/.test(i.message))).toBe(
      true,
    )
    expect(
      run({ controlJsonId: 'c_items', kind: 'field', path: 'amount' }).some(
        (i) => i.severity === 'error',
      ),
    ).toBe(true)
  })
  it('flags table columns that left the form', () => {
    const issues = run({
      columns: [{ columnJsonId: 'k_old', path: 'name' }],
      controlJsonId: 'c_items',
      kind: 'table',
      path: 'items',
    })
    expect(issues[0]).toMatchObject({ column: 0, severity: 'error' })
  })
  it('lists unmapped required fields and drift', () => {
    expect(unmappedRequired(form, []).map((f) => f.label)).toEqual(['Vendor'])
    expect(unmappedRequired(form, [], ['c_vendor'])).toEqual([])
    expect(
      missingControls(form, [
        { controlJsonId: 'zz', kind: 'field', path: 'a' },
      ]),
    ).toEqual(['zz'])
  })
})
