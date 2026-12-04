import { describe, expect, it } from 'vitest'
import {
  getHumanTaskIssues,
  hasActionsSetUp,
  hasAfterSetUp,
} from './humanTaskIssues'

const base = {
  dynamicUserFieldError: undefined,
  outgoingRouteCount: 1,
  slaError: null,
  usesPdfTemplate: true,
}

const codes = (data: Record<string, unknown>, extra = {}) =>
  getHumanTaskIssues({ ...base, data, ...extra }).map((i) => i.code)

describe('getHumanTaskIssues', () => {
  it('is empty for a step with a manager assignee and a route', () => {
    expect(codes({ isManagerEnabled: true })).toEqual([])
  })

  it('counts portal users as someone who can start the workflow', () => {
    expect(codes({ allowPortalUsers: true })).toEqual([])
  })

  it('flags a step nobody gets', () => {
    expect(getHumanTaskIssues({ ...base, data: {} })).toEqual([
      { code: 'noAssignee', tab: 'people' },
    ])
  })

  it('flags switched-on assignee methods with nothing picked', () => {
    expect(
      codes({
        isActedActivityEnabled: true,
        isGroupEnabled: true,
        isMasterUserEnabled: true,
        isUserEnabled: true,
        selectedGroups: [],
        selectedUsers: [],
      }),
    ).toEqual([
      'usersMissing',
      'groupsMissing',
      'masterColumnMissing',
      'actedActivityMissing',
    ])
  })

  it('passes the dynamic user field error through only when that method is on', () => {
    const err = { dynamicUserFieldError: 'Select a field' }
    expect(codes({ isManagerEnabled: true }, err)).toEqual([])
    expect(codes({ isDynamicUserEnabled: true }, err)).toEqual([
      'dynamicUserField',
    ])
  })

  it('puts SLA, sub-workflow, PDF template and route problems on their tabs', () => {
    const issues = getHumanTaskIssues({
      data: {
        generatePDF: true,
        isManagerEnabled: true,
        pdfTemplateJson: '{ not json',
        subWorkflowId: 0,
        workflowInitiator: true,
      },
      outgoingRouteCount: 0,
      slaError: 'Set a duration',
      usesPdfTemplate: true,
    })
    expect(issues).toEqual([
      { code: 'sla', tab: 'deadline' },
      { code: 'subWorkflowMissing', tab: 'after' },
      { code: 'pdfTemplateInvalid', tab: 'after' },
      { code: 'noRoutes', tab: 'routes' },
    ])
  })

  it('ignores the PDF template where the step has none, and an empty template', () => {
    const data = { generatePDF: true, isManagerEnabled: true }
    expect(
      codes({ ...data, pdfTemplateJson: '{' }, { usesPdfTemplate: false }),
    ).toEqual([])
    expect(codes({ ...data, pdfTemplateJson: '  ' })).toEqual([])
  })
})

describe('tab Done / Off states', () => {
  it('Actions is Off until a requirement, checklist or field rule is set', () => {
    expect(hasActionsSetUp({})).toBe(false)
    expect(hasActionsSetUp({ checklistItems: [], formEditAccess: 'ALL' })).toBe(
      false,
    )
    expect(hasActionsSetUp({ documentRequired: true })).toBe(true)
    expect(hasActionsSetUp({ checklistItems: [{ id: '1' }] })).toBe(true)
    expect(hasActionsSetUp({ formVisibilityAccess: 'CUSTOM' })).toBe(true)
  })

  it('After is Off until a file or a linked workflow is set', () => {
    expect(hasAfterSetUp({ generatePDF: false })).toBe(false)
    expect(hasAfterSetUp({ generateCSV: true })).toBe(true)
    expect(hasAfterSetUp({ workflowInitiator: true })).toBe(true)
  })
})
