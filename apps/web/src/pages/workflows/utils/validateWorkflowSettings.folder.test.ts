import { describe, expect, it } from 'vitest'
import { validateWorkflowSettings } from './validateWorkflowSettings'

const publish = (workflowName: string) =>
  validateWorkflowSettings({
    folder: null,
    form: 'form-1',
    initiateUsing: 'document-form',
    status: 'PUBLISHED',
    workflowName,
  })

describe('folder requirement', () => {
  it('is skipped for Document Approval, which starts from a filed document', () => {
    expect(publish('Document Approval').isValid).toBe(true)
  })

  it('still applies to every other workflow', () => {
    expect(publish('Accounts Payable').errors.folder).toBe('Folder is required')
  })
})
