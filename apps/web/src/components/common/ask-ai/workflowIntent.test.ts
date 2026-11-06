import { describe, expect, it } from 'vitest'
import { detectWorkflowIntent } from './workflowIntent'

describe('detectWorkflowIntent', () => {
  it.each([
    'Initiate workflow',
    'start a new workflow',
    'start a new workflow request',
    'I mean start a new workflow request',
    'raise new reqest',
    'raise a new request',
    'new request',
    'I want to submit a request',
    'create a ticket',
    'can I start a workflow',
    'kick off a new workflow',
  ])('opens the workflow form for %s', (text) => {
    expect(detectWorkflowIntent(text)).toBe('Initiate workflow')
  })

  it.each([
    'Show my pending requests',
    'my requests',
    'show pending requests',
    'track my open requests',
  ])('opens the request list for %s', (text) => {
    expect(detectWorkflowIntent(text)).toBe('Show my pending requests')
  })

  it.each([
    'how many invoices are pending?',
    'show request REQ-2',
    'open INV-2026-6001',
    'what is the status of the request',
    'is there any invoice from apex',
    'find documents from apex',
    'who started the workflow',
    '',
  ])('leaves %s to the normal assistant', (text) => {
    expect(detectWorkflowIntent(text)).toBeNull()
  })
})
