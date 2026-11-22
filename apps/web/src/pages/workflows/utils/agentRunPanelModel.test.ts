import { describe, expect, it } from 'vitest'
import { normalizeRunView } from '@/api/v6/agentRunPanel'
import {
  caseInputs,
  defaultCaseName,
  hasTechnicalDetail,
  isTerminalStatus,
  parseExpected,
  parseTicketRef,
  summariseTrace,
  traceItems,
  versionChoices,
} from './agentRunPanelModel'

const WF = '11111111-1111-4111-8111-111111111111'
const INST = '22222222-2222-4222-8222-222222222222'

describe('versionChoices', () => {
  it('offers the pending draft and the published version', () => {
    const out = versionChoices([
      { id: 'a', number: 2, state: 'published' },
      { id: 'b', number: 3, state: 'draft' },
      { id: 'c', number: 1, state: 'retired' },
    ])
    expect(out).toEqual([
      { id: 'b', key: 'draft', number: 3 },
      { id: 'a', key: 'published', number: 2 },
    ])
  })
  it('offers one choice when the newest saved version is the published one', () => {
    expect(
      versionChoices([
        { id: 'a', number: 2, state: 'published' },
        { id: 'c', number: 1, state: 'retired' },
      ]),
    ).toEqual([{ id: 'a', key: 'published', number: 2 }])
  })
  it('falls back to the newest version when nothing is published', () => {
    expect(versionChoices([{ id: 'a', number: 1, state: 'draft' }])).toEqual([
      { id: 'a', key: 'draft', number: 1 },
    ])
    expect(versionChoices([])).toEqual([])
  })
})

describe('parseTicketRef', () => {
  it('reads the workflow and ticket from a pasted address', () => {
    expect(
      parseTicketRef(
        `https://app.example.com/requests?workflowId=${WF}&processId=${INST}&tab=agent#x`,
      ),
    ).toEqual({ instanceId: INST, workflowId: WF })
  })
  it('takes a bare ticket id for the open workflow', () => {
    expect(parseTicketRef(INST, WF)).toEqual({
      instanceId: INST,
      workflowId: WF,
    })
    expect(parseTicketRef(INST, 12)).toBeNull()
    expect(parseTicketRef(INST)).toBeNull()
  })
  it('refuses anything else', () => {
    expect(parseTicketRef('')).toBeNull()
    expect(parseTicketRef('REQ-1042', WF)).toBeNull()
    expect(parseTicketRef(`?workflowId=${WF}`)).toBeNull()
  })
})

describe('trace lines', () => {
  const view = normalizeRunView({
    run: { outcome: 'qualify', status: 'succeeded' },
    trace: {
      narrative: [
        {
          kind: 'tool_call',
          seq: 2,
          text: 'Looked up travel in limits',
          tone: 'neutral',
        },
        {
          kind: 'validator',
          seq: 3,
          text: 'A check needs attention',
          tone: 'warning',
        },
        {
          kind: 'final',
          seq: null,
          text: 'The agent finished',
          tone: 'success',
        },
      ],
      steps: [
        {
          kind: 'tool_call',
          ms: 12,
          sentence: 'Looked up travel in limits',
          seq: 2,
        },
        {
          accepted: false,
          kind: 'validator',
          ms: 3,
          sentence: 'A check needs attention',
          seq: 3,
        },
      ],
    },
  })
  it('lines the sentences up with their steps', () => {
    const items = traceItems(view)
    expect(items.map((i) => i.text)).toEqual([
      'Looked up travel in limits',
      'A check needs attention',
      'The agent finished',
    ])
    expect(items[0].step?.ms).toBe(12)
    expect(items[2].step).toBeUndefined()
    expect(summariseTrace(items)).toEqual({ steps: 3, warnings: 1 })
  })
  it('only offers a detail when the API sent more than the sentence', () => {
    const items = traceItems(view)
    expect(hasTechnicalDetail(items[0].step)).toBe(false)
    expect(hasTechnicalDetail(items[1].step)).toBe(true) // `accepted` came through: an admin answer
    expect(view.restricted).toBe(false)
  })
  it('falls back to the steps own sentences', () => {
    const items = traceItems({
      narrative: [],
      steps: [
        { kind: 'tool_call', sentence: 'Read a document', seq: 1 },
        { kind: 'model_call', sentence: null, seq: 2 },
      ],
    })
    expect(items.map((i) => i.text)).toEqual(['Read a document'])
  })
  it('marks a restricted answer', () => {
    expect(
      normalizeRunView({ restricted: true, run: { status: 'running' } })
        .restricted,
    ).toBe(true)
    expect(isTerminalStatus('running')).toBe(false)
    expect(isTerminalStatus('review')).toBe(true)
  })
})

describe('test case helpers', () => {
  it('stores what was run, never file contents', () => {
    expect(
      caseInputs({
        files: [{ blobPath: 'agent-test/x_a.pdf', name: 'a.pdf' }],
        message: '  hello ',
        ticket: { activityId: 'n1', instanceId: INST, workflowId: WF },
      }),
    ).toEqual({
      files: [{ blob_path: 'agent-test/x_a.pdf', name: 'a.pdf' }],
      message: 'hello',
      ticket: { activity_id: 'n1', instance_id: INST, workflow_id: WF },
    })
    expect(caseInputs({ files: [] })).toEqual({})
  })
  it('parses the edited expected output', () => {
    expect(parseExpected('{"a":1}')).toEqual({ ok: true, value: { a: 1 } })
    expect(parseExpected('[1]')).toEqual({ ok: false })
    expect(parseExpected('{oops')).toEqual({ ok: false })
  })
  it('names a case after its input', () => {
    expect(
      defaultCaseName({ files: [], message: 'Quote  3 pallets\nto Leeds' }),
    ).toBe('Quote 3 pallets to Leeds')
    expect(defaultCaseName({ files: ['po.pdf'] })).toBe('po.pdf')
    expect(defaultCaseName({ files: [], ticket: true })).toBe('Ticket')
  })
})
