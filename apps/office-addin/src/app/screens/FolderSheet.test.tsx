import { cleanup, render, screen } from '@testing-library/react'

import { FolderSheet } from './FolderSheet'

const props = { current: { repositoryId: '', path: [] as string[] }, onSelect: vi.fn(), onClose: vi.fn(), onToast: vi.fn() }

describe('Choose a folder', () => {
  afterEach(cleanup)

  it('with no repository says so, rather than "No repository matches", and cannot Select', () => {
    render(<FolderSheet repos={[]} {...props} />)
    expect(screen.getByText('No repositories are available for your account in this organisation. Ask your EZOFIS administrator.')).toBeTruthy()
    expect(screen.queryByText('No repository matches.')).toBeNull()
    expect((screen.getByText('Select') as HTMLButtonElement).disabled).toBe(true)
  })

  it('with repositories lists them', () => {
    render(<FolderSheet repos={[{ id: 'r1', name: 'Accounts Payable', description: null, fileCount: 1 }]} {...props} />)
    expect(screen.getByText('Accounts Payable')).toBeTruthy()
    expect(screen.queryByText(/No repositor/)).toBeNull()
  })
})
