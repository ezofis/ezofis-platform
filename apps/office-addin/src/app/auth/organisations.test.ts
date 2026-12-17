import { noRepositoriesMessage } from './organisations'
import { hasSeveralOrganisations, type Session } from './session'

const base: Session = { accessToken: 'a.b.c', expiresAt: Date.now() + 3_600_000, tenantId: 't1', tenantName: 'Ezofis', email: 'priya@example.com', userId: 'u1' }

describe('organisations', () => {
  it('has several organisations only with more than one in the list', () => {
    expect(hasSeveralOrganisations(base)).toBe(false)
    expect(hasSeveralOrganisations({ ...base, tenants: [{ tenantId: 't1', name: 'Ezofis' }] })).toBe(false)
    expect(hasSeveralOrganisations({ ...base, tenants: [{ tenantId: 't1', name: 'Ezofis' }, { tenantId: 't2', name: 'Contoso' }] })).toBe(true)
  })

  it('names the organisation when there is nothing to upload to', () => {
    expect(noRepositoriesMessage(base)).toBe("You don't have access to any repositories in Ezofis. Ask your EZOFIS administrator.")
  })

  it('points to the switcher when the account is in several organisations', () => {
    const several = { ...base, tenants: [{ tenantId: 't1', name: 'Ezofis' }, { tenantId: 't2', name: 'Contoso' }] }
    expect(noRepositoriesMessage(several)).toContain('in Ezofis')
    expect(noRepositoriesMessage(several)).toContain('switch')
  })
})
