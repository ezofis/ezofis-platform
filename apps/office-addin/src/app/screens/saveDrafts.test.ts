import { setHost } from '../host'
import { DRAFT_MAX_AGE_MS, clearDraft, loadDraft, saveDraft, type DraftScope } from './saveDrafts'

const scope: DraftScope = { account: 'Priya@example.com', tenantId: 't1', messageId: '<a@example.com>' }
const draft = { repoId: 'r1', values: { Supplier: 'Velotics', 'Document Type': '' }, on: { email: true, a1: false }, after: 'none' as const, aiFilled: ['Supplier'], aiFolder: true }

describe('Save drafts', () => {
  beforeEach(() => {
    setHost('outlook')
    window.localStorage.clear()
  })

  it('keeps partial values (empty required fields too) and gives them back', () => {
    expect(saveDraft(scope, draft)).toBe(true)
    expect(loadDraft(scope)).toMatchObject(draft)
  })

  it('keeps each Outlook account, organisation and email apart', () => {
    saveDraft(scope, draft)
    expect(loadDraft({ ...scope, account: 'other@example.com' })).toBeNull()
    expect(loadDraft({ ...scope, tenantId: 't2' })).toBeNull()
    expect(loadDraft({ ...scope, messageId: '<b@example.com>' })).toBeNull()
    // The address is matched whatever its case.
    expect(loadDraft({ ...scope, account: 'priya@example.com' })).not.toBeNull()
  })

  it('is gone once cleared (saved or discarded), and drafts older than 30 days are dropped', () => {
    saveDraft(scope, draft)
    clearDraft(scope)
    expect(loadDraft(scope)).toBeNull()
    const old = Date.now() - DRAFT_MAX_AGE_MS - 1000
    saveDraft(scope, draft, old)
    expect(loadDraft(scope)).toBeNull()
    saveDraft({ ...scope, messageId: '<c@example.com>' }, draft)
    expect(Object.keys(window.localStorage).filter((k) => k.includes('draft.'))).toHaveLength(1)
  })

  it('keeps nothing for an email without an id', () => {
    expect(saveDraft({ ...scope, messageId: '' }, draft)).toBe(false)
    expect(loadDraft({ ...scope, messageId: '' })).toBeNull()
  })

  it('keeps Word and Outlook drafts apart', () => {
    saveDraft(scope, draft)
    setHost('word')
    expect(loadDraft(scope)).toBeNull()
  })
})
