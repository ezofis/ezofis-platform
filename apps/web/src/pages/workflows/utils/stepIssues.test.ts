import { describe, expect, it } from 'vitest'
import { countStepIssues, getStepKind } from './stepIssues'

const node = (id: string, data: Record<string, unknown>) => ({ data, id })

describe('getStepKind', () => {
  it('names the step types the canvas shows', () => {
    expect(getStepKind({ toolType: 'manual_user' })).toBe('human')
    expect(getStepKind({ toolType: 'form_submission' })).toBe('start')
    expect(getStepKind({ toolType: 'gmail' })).toBe('email')
    expect(getStepKind({ toolType: 'ap_agent' })).toBe('agent')
    expect(getStepKind({ toolType: 'end' })).toBe('end')
    expect(getStepKind({ toolType: 'something_new' })).toBeNull()
  })
})

describe('countStepIssues', () => {
  it('counts a human task with nobody and no route', () => {
    const task = node('a', { toolType: 'manual_user' })
    expect(countStepIssues(task, [task], [])).toBe(2)
  })

  it('is zero for a set-up human task', () => {
    const task = node('a', { isManagerEnabled: true, toolType: 'manual_user' })
    expect(countStepIssues(task, [task], [{ id: 'e', source: 'a' }])).toBe(0)
  })

  it('flags an email step that watches no mailbox', () => {
    const mail = node('m', { toolType: 'outlook' })
    const routes = [{ id: 'e', source: 'm' }]
    const count = (hasMailbox?: boolean) =>
      countStepIssues(mail, [mail], routes, { hasMailbox })
    expect(count(false)).toBe(1)
    expect(count(true)).toBe(0)
    expect(count(undefined)).toBe(0)
  })

  it('asks for no mailbox when users connect their own', () => {
    const routes = [{ id: 'e', source: 'm' }]
    const count = (mailboxAccess: string) => {
      const mail = node('m', { mailboxAccess, toolType: 'gmail' })
      return countStepIssues(mail, [mail], routes, { hasMailbox: false })
    }
    // 'selected' with nobody picked still counts one: the missing person.
    expect(count('selected')).toBe(1)
    expect(count('all')).toBe(0)
    expect(count('off')).toBe(1)
  })

  it('asks for a person when only picked people may start and none is', () => {
    const routes = [{ id: 'e', source: 'm' }]
    const count = (data: Record<string, unknown>) => {
      const mail = node('m', { toolType: 'gmail', ...data })
      return countStepIssues(mail, [mail], routes, { hasMailbox: true })
    }
    expect(count({ uploadAccess: 'selected' })).toBe(1)
    expect(count({ mailboxAccess: 'selected', selectedUsers: [] })).toBe(1)
    expect(count({ mailboxAccess: 'selected', selectedUsers: ['u'] })).toBe(0)
    expect(count({ mailboxAccess: 'all', uploadAccess: 'all' })).toBe(0)
  })

  it('flags an email step with nothing after it', () => {
    const mail = node('m', { toolType: 'gmail' })
    expect(countStepIssues(mail, [mail], [])).toBe(1)
    expect(countStepIssues(mail, [mail], [{ id: 'e', source: 'm' }])).toBe(0)
  })

  it('flags an End step whose restart has no stage or a removed step', () => {
    const task = node('t', { label: 'Review', toolType: 'manual_user' })
    const end = node('x', {
      reprocess: {
        audience: 'stages',
        audienceStageIds: [],
        enabled: true,
        targetBlockId: 'gone',
      },
      toolType: 'end',
      type: 'end',
    })
    expect(countStepIssues(end, [task, end], [])).toBe(2)
  })

  it('ignores restart settings while restart is off', () => {
    const end = node('x', {
      reprocess: { enabled: false, targetBlockId: 'gone' },
      toolType: 'end',
    })
    expect(countStepIssues(end, [end], [])).toBe(0)
  })

  it('counts an AP agent with bad weights, thresholds and no route', () => {
    const ap = node('p', {
      thresholds: { approved: 60, partial: 70 },
      toolType: 'ap_agent',
      weights: [{ value: 40 }],
    })
    expect(countStepIssues(ap, [ap], [])).toBe(3)
    const ok = node('q', {
      toolType: 'ap_agent',
      weights: [{ value: 60 }, { value: 40 }],
    })
    expect(countStepIssues(ok, [ok], [{ id: 'e', source: 'q' }])).toBe(0)
  })

  it('flags an OCR agent with nothing after it', () => {
    const ocr = node('o', { toolType: 'ocr_agent' })
    expect(countStepIssues(ocr, [ocr], [])).toBe(1)
    expect(countStepIssues(ocr, [ocr], [{ id: 'e', source: 'o' }])).toBe(0)
  })

  it('flags a drive step with no connection, folder or route', () => {
    const drive = node('d', { toolType: 'google_drive' })
    expect(countStepIssues(drive, [drive], [])).toBe(3)
    const set = node('s', {
      connectorId: 'c1',
      path: '/Invoices',
      toolType: 'onedrive',
    })
    expect(countStepIssues(set, [set], [{ id: 'e', source: 's' }])).toBe(0)
  })

  it('flags a Slack step with nothing after it', () => {
    const slack = node('s', { toolType: 'slack' })
    expect(countStepIssues(slack, [slack], [])).toBe(1)
  })

  it('flags a condition with no path out', () => {
    const cond = node('c', { toolType: 'condition' })
    expect(countStepIssues(cond, [cond], [])).toBe(1)
  })

  it('flags a workflow connector with no workflow and no route', () => {
    const c = node('c', { toolType: 'workflow_connector' })
    expect(countStepIssues(c, [c], [])).toBe(2)
    expect(countStepIssues(c, [c], [{ id: 'e', source: 'c' }])).toBe(1)
  })
})
