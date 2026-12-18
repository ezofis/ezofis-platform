import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentBuilderApi } from '@/api/v6/agentBuilder'
import apSetupPayloads from '@/pages/dashboard/workflows/accounts-payable/constants/apSetupPayloads.json'
import {
  AP_INVOICE_FIELD_PATHS,
  AP_INVOICE_STATUS_OPTIONS,
  apInvoiceAgentSlug,
  formControlsOf,
  toApInvoiceStep,
} from './apInvoiceStep'

vi.mock('@/api/v6/agentBuilder', () => ({
  agentBuilderApi: { listAgents: vi.fn() },
}))

const listAgents = agentBuilderApi.listAgents as unknown as ReturnType<
  typeof vi.fn
>

const IDS = { formId: 'form-1', poMaster: 'master-1' }

interface TestBlock {
  id: string
  type: string
  left?: number
  top?: number
  settings: {
    agentNode: {
      agentSlug: string
      apResult: unknown
      form: {
        formId: string
        mapping: Array<{ controlJsonId: string; kind: string; path: string }>
      }
      onFailed: unknown
      outcomes: Record<string, string>
      pinnedVersion: unknown
      recordSources: unknown
      versionPolicy: string
    }
    label?: string
    toolType?: string
  }
}

interface TestRule {
  fromBlockId: string
  id: string
  proceedAction: string
}

const template = () =>
  JSON.parse(JSON.stringify(apSetupPayloads.workflowPayload)) as {
    blocks: TestBlock[]
    rules: TestRule[]
  }

const convert = () =>
  toApInvoiceStep(template(), {
    ...IDS,
    formPayload: apSetupPayloads.formPayload,
  })

describe('toApInvoiceStep on the AP setup template', () => {
  it('turns the AP AGENT block into the AP Invoice agent step, keeping its place, label and routes', () => {
    const before = template()
    const old = before.blocks.find((b) => b.type === 'AP_AGENT')!
    const after = convert()
    expect(after.blocks.some((b) => b.type === 'AP_AGENT')).toBe(false)
    const block = after.blocks.find((b) => b.id === old.id)!
    expect(block.type).toBe('AGENT')
    expect([block.left, block.top]).toEqual([old.left, old.top])
    expect(block.settings.label).toBe(old.settings.label)
    expect(block.settings.toolType).toBe('agent')
    for (const key of ['apAgent', 'formId', 'resource', 'poMasterSourceType'])
      expect(block.settings).not.toHaveProperty(key)
    expect(after.rules).toEqual(before.rules)
    expect(after.blocks.length).toBe(before.blocks.length)
  })

  it('writes the agent node proven on nonprod', () => {
    const block = convert().blocks.find((b) => b.type === 'AGENT')!
    const node = block.settings.agentNode
    expect(node.agentSlug).toBe('ap-invoice')
    expect(node.versionPolicy).toBe('latest')
    expect(node.pinnedVersion).toBeNull()
    expect(node.apResult).toEqual({
      enabled: true,
      fileDocument: true,
      path: 'ap_result',
    })
    expect(node.recordSources).toEqual({ po_master: 'master-1' })
    expect(node.form.formId).toBe('form-1')
  })

  it('maps all 15 invoice fields by label to the template form controls', () => {
    const block = convert().blocks.find((b) => b.type === 'AGENT')!
    const { mapping } = block.settings.agentNode.form
    expect(mapping).toHaveLength(15)
    const controls = new Map(
      formControlsOf(apSetupPayloads.formPayload).map((c) => [c.id, c.label]),
    )
    for (const m of mapping) {
      expect(m.kind).toBe('field')
      expect(AP_INVOICE_FIELD_PATHS[controls.get(m.controlJsonId)!]).toBe(
        m.path,
      )
    }
    expect(mapping).toContainEqual({
      controlJsonId: 'RXwLGHILLrreMmRqlk9mj',
      kind: 'field',
      path: 'invoice.po_number',
    })
  })

  it('wires the five outcomes to the template routes and failures to review', () => {
    const before = template()
    const apId = before.blocks.find((b) => b.type === 'AP_AGENT')!.id
    const routeOf = (action: string) =>
      before.rules.find(
        (r) => r.fromBlockId === apId && r.proceedAction === action,
      )!.id
    const node = convert().blocks.find((b) => b.type === 'AGENT')!.settings
      .agentNode
    expect(node.outcomes).toEqual({
      DUPLICATE: routeOf('DUPLICATE'),
      MATCHED: routeOf('MATCHED'),
      NON_INVOICE: routeOf('NON-INVOICE'),
      NOT_MATCHED: routeOf('NOT MATCHED'),
      PARTIALLY_MATCHED: routeOf('PARTIALLY MATCHED'),
    })
    expect(node.onFailed).toEqual({
      policy: 'route_to_review',
      ruleId: routeOf('NOT MATCHED'),
    })
  })

  it('does not change its input and leaves a workflow without AP AGENT alone', () => {
    const input = template()
    const copy = JSON.parse(JSON.stringify(input))
    toApInvoiceStep(input, { ...IDS, formPayload: apSetupPayloads.formPayload })
    expect(input).toEqual(copy)
    const plain = { blocks: [{ id: 's', type: 'START' }], rules: [] }
    expect(toApInvoiceStep(plain, { ...IDS, formPayload: {} })).toEqual(plain)
  })
})

describe('the AP setup request form', () => {
  it('offers every Matched Status the AP Invoice step can write', () => {
    const text = JSON.stringify(apSetupPayloads.formPayload)
    expect(text).toContain(`"customOptions":"${AP_INVOICE_STATUS_OPTIONS}"`)
  })
})

describe('apInvoiceAgentSlug', () => {
  afterEach(() => vi.clearAllMocks())

  const agent = (slug: string, currentVersion: null | number) => ({
    currentVersion,
    slug,
  })

  it('finds ap-invoice only with a current (published) version', async () => {
    listAgents.mockResolvedValue([agent('ap-invoice', 3)])
    expect(await apInvoiceAgentSlug()).toBe('ap-invoice')
    listAgents.mockResolvedValue([agent('ap-invoice', null)])
    expect(await apInvoiceAgentSlug()).toBeNull()
    listAgents.mockResolvedValue([agent('ftl-quote', 1)])
    expect(await apInvoiceAgentSlug()).toBeNull()
  })

  it('finds a copy of it, but prefers the released one', async () => {
    listAgents.mockResolvedValue([
      agent('ap-invoice-reader', 1),
      agent('ap-invoice-2', 1),
    ])
    expect(await apInvoiceAgentSlug()).toBe('ap-invoice-2')
    listAgents.mockResolvedValue([
      agent('ap-invoice-2', 1),
      agent('ap-invoice', 3),
    ])
    expect(await apInvoiceAgentSlug()).toBe('ap-invoice')
  })

  it('counts an error (Agent Builder off, no access) as no agent', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    listAgents.mockRejectedValue(new Error('403'))
    expect(await apInvoiceAgentSlug()).toBeNull()
  })
})
