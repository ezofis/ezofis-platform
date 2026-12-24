import { describe, expect, it } from 'vitest'
import type { AuditRunStep } from '@/api/v6/auditLogs'
import { customerSteps } from './auditLabels'

const step = (
  seq: number,
  name: string,
  summary: null | string = null,
  status = 'done',
): AuditRunStep =>
  ({
    durationMs: 5,
    errorMessage: null,
    evidence: null,
    name,
    seq,
    status,
    summary,
  }) as AuditRunStep

describe('customerSteps', () => {
  it('says what the answer, its check and its fix found in older runs', () => {
    const steps = customerSteps([
      step(1, 'Tool: submit_output', '1 error'),
      step(2, 'Check result'),
      step(3, 'Fix result'),
      step(4, 'AI call'),
      step(5, 'Tool: submit_output'),
      step(6, 'Check result'),
    ])
    expect(steps.map((s) => [s.name, s.summary, s.status])).toEqual([
      ['Prepared its answer', '1 problem found in this answer', 'review'],
      [
        "Checked the answer against the agent's rules",
        'Problems found, sent back to fix',
        'review',
      ],
      [
        'Corrected the answer',
        'The agent fixed the problems and answered again',
        'done',
      ],
      ['Prepared its answer', 'Answer accepted', 'done'],
      [
        "Checked the answer against the agent's rules",
        'All checks passed',
        'done',
      ],
    ])
  })

  it('reads counts as what was found', () => {
    const steps = customerSteps([
      step(1, 'Tool: search_tickets', '0 tickets'),
      step(2, 'Tool: find_record', '1 record'),
      step(3, 'Tool: read_document', '2 pages'),
      step(4, 'Tool: list_attachments', '2 attachments'),
    ])
    expect(steps.map((s) => [s.name, s.summary])).toEqual([
      [
        'Checked earlier tickets for the same details',
        'No earlier ticket has the same details',
      ],
      [
        'Looked it up in the master list',
        'Found the matching entry in the master list',
      ],
      ['Read the document', '2 pages'],
      ['Checked the attachments', '2 attachments found'],
    ])
  })

  it('keeps what a search looked for and found', () => {
    const steps = customerSteps([
      step(
        1,
        'Tool: search_tickets',
        '2 earlier tickets have Invoice Number INV-1043: REQ-12, REQ-18',
      ),
      step(2, 'Tool: find_record', 'Found PO Number 90004 in PO Master'),
    ])
    expect(steps.map((s) => s.summary)).toEqual([
      '2 earlier tickets have Invoice Number INV-1043: REQ-12, REQ-18',
      'Found PO Number 90004 in PO Master',
    ])
  })

  it('keeps the new summaries the agents write', () => {
    const steps = customerSteps([
      step(1, 'Check result', '1 problem found: Total is wrong', 'review'),
    ])
    expect(steps[0].summary).toBe('1 problem found: Total is wrong')
    expect(steps[0].status).toBe('review')
  })
})
