// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import {
  isAgentNodeAvailable,
  normalizeAgentList,
  normalizeStatus,
  normalizeSummary,
} from '@/api/v6/agentBuilder'
import { loadContractFixture } from '@/test-utils/contractFixtures'
vi.mock('@/api/axios', () => ({ axiosV6: {} }))

import {
  type AgentNodeSettings,
  createAgentNode,
  defaultApResult,
  extractFormControls,
  hasAgentErrors,
  isFormNoteOn,
  suggestMappingLocal,
  validateAgentNode,
} from './agentNode'
import { getAgentNodeErrors } from './validateWorkflowSettings'

const agentsList = loadContractFixture('responses/agents.list.json')
const statusFixture = loadContractFixture('responses/status.json')
const summaryFixture = loadContractFixture(
  'responses/version-summary.ftl-qualify.json',
)
const qualifyNode = loadContractFixture('node-settings/qualify.agent-node.json')

const node = qualifyNode as unknown as AgentNodeSettings
const summary = normalizeSummary({ summary: summaryFixture })
const rules = ['r_qualify', 'r_needs_review', 'r_disqualify']
const codes = (n: AgentNodeSettings | null, ruleIds = rules, extra = {}) =>
  validateAgentNode(n, { ruleIds, summary, ...extra }).map((i) => i.code)

describe('agent builder API normalisers', () => {
  it('reads the status fixture and gates the node on flag, tenant and view', () => {
    const status = normalizeStatus(statusFixture)
    expect(isAgentNodeAvailable(status)).toBe(true)
    expect(isAgentNodeAvailable({ ...status, enabled: false })).toBe(false)
    expect(isAgentNodeAvailable({ ...status, tenantAllowed: false })).toBe(
      false,
    )
    expect(isAgentNodeAvailable({ ...status, permissions: ['edit'] })).toBe(
      false,
    )
    expect(isAgentNodeAvailable(null)).toBe(false)
  })

  it('reads snake_case and camelCase agent lists', () => {
    const list = normalizeAgentList(agentsList)
    expect(list.map((a) => a.slug)).toEqual([
      'document-preparation',
      'ftl-qualify',
    ])
    expect(list[1].currentVersion).toBe(1)
    expect(list[1].tabTitle).toBe('Qualifier')
    const camel = normalizeAgentList({
      agents: [
        { currentVersion: 3, display: { tabTitle: 'X' }, name: 'A', slug: 'a' },
      ],
    })
    expect(camel[0]).toMatchObject({ currentVersion: 3, tabTitle: 'X' })
  })

  it('flattens the version summary: outcomes, validators, tables with columns', () => {
    expect(summary.outcomes.map((o) => o.outcome)).toEqual([
      'QUALIFY',
      'DISQUALIFY',
      'NEEDS_REVIEW',
    ])
    expect(summary.validators.some((v) => v.id === 'FTL-NEWCON')).toBe(true)
    const table = summary.properties.find((p) => p.path === 'matched_items')
    expect(table?.kind).toBe('array')
    expect(table?.columns?.map((c) => c.path)).toContain('catalog_ref')
    expect(summary.properties[0].path).toBe('decision')
  })

  it('treats an array of strings (flags) as a list field, not a table; only an array of objects is a table', () => {
    const props = summary.properties
    expect(props.find((p) => p.path === 'flags')?.kind).toBe('string')
    expect(props.find((p) => p.path === 'rule_ids')?.kind).toBe('string')
    expect(props.find((p) => p.path === 'matched_items')?.kind).toBe('array')
  })
})

describe('validateAgentNode', () => {
  it('accepts the contract fixture', () => {
    expect(validateAgentNode(node, { ruleIds: rules, summary })).toEqual([])
  })

  it('flags a node with no agent', () => {
    expect(codes(createAgentNode())).toEqual(['missing_agent'])
    expect(codes(null)).toEqual(['missing_agent'])
  })

  it('flags unrouted outcomes (error unless failures go to review)', () => {
    const n = {
      ...node,
      outcomes: { QUALIFY: 'r_qualify' },
      onFailed: { policy: 'stop' as const },
    }
    const issues = validateAgentNode(n, { ruleIds: rules, summary })
    const unrouted = issues.filter((i) => i.code === 'unrouted_outcome')
    expect(unrouted.map((i) => i.path)).toEqual([
      'outcomes.DISQUALIFY',
      'outcomes.NEEDS_REVIEW',
    ])
    expect(unrouted.every((i) => i.severity === 'error')).toBe(true)
    const soft = validateAgentNode(
      {
        ...n,
        onFailed: { policy: 'route_to_review', ruleId: 'r_needs_review' },
      },
      { ruleIds: rules, summary },
    ).filter((i) => i.code === 'unrouted_outcome')
    expect(soft.every((i) => i.severity === 'warning')).toBe(true)
  })

  it('flags routes that no longer exist and a missing review route', () => {
    expect(codes(node, ['r_qualify'])).toContain('unknown_rule_id')
    expect(
      codes({ ...node, onFailed: { policy: 'route_to_review' } }),
    ).toContain('missing_failure_route')
  })

  it('flags inverted thresholds and a pinned version without a number', () => {
    expect(
      codes({ ...node, scoring: { autoProceedAt: 0.4, reviewBelow: 0.6 } }),
    ).toContain('scoring_thresholds_inverted')
    expect(codes({ ...node, pinnedVersion: undefined })).toContain(
      'pinned_version_missing',
    )
  })

  it('flags bad inputs', () => {
    const n = {
      ...node,
      inputs: { fields: { a: 'oops' }, steps: { prep: '' } },
    }
    expect(codes(n).filter((c) => c === 'invalid_input')).toHaveLength(2)
  })

  it('checks the mapping against the form controls', () => {
    const controls = extractFormControls({
      panels: [
        {
          fields: [
            {
              id: 'ctl_project_type',
              label: 'Project type',
              type: 'SHORT_TEXT',
            },
            {
              id: 'ctl_req',
              label: 'Customer ref',
              type: 'SHORT_TEXT',
              settings: { validation: { required: true } },
            },
          ],
        },
      ],
    })
    const issues = validateAgentNode(node, {
      controls,
      ruleIds: rules,
      summary,
    })
    expect(
      issues.filter((i) => i.code === 'unknown_control').length,
    ).toBeGreaterThan(0)
    const req = issues.find((i) => i.code === 'unmapped_required_field')
    expect(req?.severity).toBe('warning')
    expect(req?.message).toContain('Customer ref')
    expect(hasAgentErrors(issues)).toBe(true)
  })

  it('getAgentNodeErrors only reports errors of agent nodes, prefixed with the label', () => {
    const errors = getAgentNodeErrors(
      [
        {
          data: {
            agentNode: createAgentNode('ftl-qualify'),
            label: 'Qualify',
            toolType: 'agent',
          },
          id: 'a',
        },
        { data: { label: 'Mail', toolType: 'gmail' }, id: 'b' },
      ],
      [],
    )
    expect(errors).toEqual(['Qualify: Route at least one agent outcome.'])
  })
})

describe('form controls and suggested mapping', () => {
  const form = {
    panels: [
      {
        fields: [
          { id: 'c1', label: 'Project Type', type: 'SHORT_TEXT' },
          { id: 'c2', label: 'Reasoning', type: 'LONG_TEXT' },
          { id: 'c3', label: 'Total', type: 'CALCULATED' },
          { id: 'c4', label: 'Divider', type: 'DIVIDER' },
          {
            id: 't1',
            label: 'Matched items',
            type: 'TABLE',
            settings: {
              specific: {
                tableColumns: [
                  { id: 'k1', label: 'Item', type: 'SHORT_TEXT' },
                  { id: 'k2', label: 'Catalog ref', type: 'SHORT_TEXT' },
                ],
              },
            },
          },
        ],
      },
    ],
  }
  it('extracts fields and tables, skipping decorations', () => {
    const controls = extractFormControls(JSON.stringify(form))
    expect(controls.map((c) => c.id)).toEqual(['c1', 'c2', 'c3', 't1'])
    expect(controls.find((c) => c.id === 't1')?.columns).toHaveLength(2)
  })
  it('suggests by label, matches table columns, never calculated fields', () => {
    const controls = extractFormControls(form)
    const out = suggestMappingLocal(summary.properties, controls)
    expect(out.find((m) => m.path === 'project_type')?.controlJsonId).toBe('c1')
    expect(out.find((m) => m.path === 'reasoning')?.controlJsonId).toBe('c2')
    const table = out.find((m) => m.path === 'matched_items')
    expect(table?.kind).toBe('table')
    expect(table?.columns).toEqual(
      expect.arrayContaining([
        { columnJsonId: 'k1', path: 'item' },
        { columnJsonId: 'k2', path: 'catalog_ref' },
      ]),
    )
    expect(out.some((m) => m.controlJsonId === 'c3')).toBe(false)
    // existing rows are kept and not suggested again
    expect(
      suggestMappingLocal(summary.properties, controls, [
        { controlJsonId: 'c1', kind: 'field', path: 'project_type' },
      ]).some((m) => m.path === 'project_type'),
    ).toBe(false)
  })
})

describe('AP result of an agent step', () => {
  it('the summary says when the agent answers with an AP result', () => {
    const ap = normalizeSummary({
      summary: {
        output_schema: {
          properties: {
            ap_result: { type: 'object' },
            decision: { type: 'string' },
          },
        },
      },
    })
    expect(ap.apResultPath).toBe('ap_result')
    expect(
      normalizeSummary({
        summary: {
          output_schema: { properties: { decision: { type: 'string' } } },
        },
      }).apResultPath,
    ).toBeUndefined()
  })

  it('a step on such an agent feeds the AP screens by default, and a switched-off step stays off', () => {
    const node = createAgentNode('ap-invoice')
    expect(defaultApResult(node, 'ap_result')).toEqual({
      enabled: true,
      fileDocument: true,
      path: 'ap_result',
    })
    expect(defaultApResult(node, undefined)).toBeNull()
    expect(
      defaultApResult({ ...node, apResult: { enabled: false } }, 'ap_result'),
    ).toBeNull()
    expect(
      defaultApResult(
        { ...node, apResult: { enabled: true, path: 'ap_result' } },
        'ap_result',
      ),
    ).toBeNull()
  })

  it('the agents list says which agents EZOFIS released (managed)', () => {
    const list = normalizeAgentList({
      agents: [{ managed: true, slug: 'ap-invoice' }, { slug: 'own' }],
    })
    expect(list.map((a) => a.managed)).toEqual([true, false])
  })
})

describe('form note switch', () => {
  it('is on for new nodes and for older nodes without the setting', () => {
    expect(isFormNoteOn(createAgentNode('document-preparation'))).toBe(true)
    expect(isFormNoteOn({ inputs: {} })).toBe(true)
    expect(isFormNoteOn({})).toBe(true)
  })

  it('is off only when the node turned it off', () => {
    expect(isFormNoteOn({ inputs: { formNote: 'off' } })).toBe(false)
    expect(isFormNoteOn({ inputs: { formNote: 'auto' } })).toBe(true)
  })
})
