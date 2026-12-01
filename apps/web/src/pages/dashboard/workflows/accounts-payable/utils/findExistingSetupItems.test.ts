import { beforeEach, describe, expect, it, vi } from 'vitest'

const get = vi.fn()
vi.mock('@/api/axios', () => ({
  axiosV6: { get: (...a: unknown[]) => get(...a) },
}))
vi.mock('@/stores/authUserStore', () => ({
  default: { getState: () => ({ session: { tenantId: 't1' } }) },
}))

const {
  findFormIdByName,
  findRepositoryIdByName,
  findWorkflowIdByName,
  formHasEntries,
} = await import('./findExistingSetupItems')

describe('findExistingSetupItems', () => {
  beforeEach(() => get.mockReset())

  it('finds a folder by name, ignoring case and spaces', async () => {
    get.mockResolvedValue({
      data: [
        { id: 'a', name: 'Other' },
        { id: 'b', name: ' accounts payable ' },
      ],
    })
    expect(await findRepositoryIdByName('Accounts Payable')).toBe('b')
    expect(get).toHaveBeenCalledWith('/repositories', {
      headers: { 'X-Tenant-Id': 't1' },
    })
  })

  it('returns empty when nothing matches', async () => {
    get.mockResolvedValue({ data: [] })
    expect(await findRepositoryIdByName('Accounts Payable')).toBe('')
  })

  it('reads forms and workflows from items', async () => {
    get.mockResolvedValueOnce({
      data: { items: [{ formId: 'f1', formName: 'PO Master' }] },
    })
    expect(await findFormIdByName('PO Master')).toBe('f1')
    get.mockResolvedValueOnce({
      data: { items: [{ id: 'w1', name: 'Accounts Payable' }] },
    })
    expect(await findWorkflowIdByName('Accounts Payable')).toBe('w1')
  })

  it('tells whether a form has entries', async () => {
    get.mockResolvedValueOnce({ data: { entries: [{ itemId: 1 }] } })
    expect(await formHasEntries('f1')).toBe(true)
    get.mockResolvedValueOnce({ data: { entries: [] } })
    expect(await formHasEntries('f1')).toBe(false)
  })
})
