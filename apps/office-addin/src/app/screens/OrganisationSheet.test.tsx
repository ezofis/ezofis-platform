import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

import { SilentSignInError } from '../auth/silent'
import { OrganisationSheet } from './OrganisationSheet'
import { PanelHeader, type PanelTab } from './Panel'

const TABS: PanelTab<'a'>[] = [{ id: 'a', icon: 'spark', label: 'Tab A', title: 'A' }]
const tenants = [
  { tenantId: 't1', name: 'Ezofis' },
  { tenantId: 't2', name: 'Contoso (test)' },
]

describe('organisation name under the title', () => {
  afterEach(cleanup)

  it('shows the name as plain text for a single organisation (no switcher)', () => {
    render(<PanelHeader tabs={TABS} tab="a" onTab={() => {}} name="Priya" organisation={{ name: 'Ezofis' }} />)
    expect(screen.getByText('Ezofis')).toBeTruthy()
    expect(screen.queryByTitle('Switch organisation')).toBeNull()
  })

  it('is a button that opens the switcher for an account in several organisations', () => {
    const onOpen = vi.fn()
    render(<PanelHeader tabs={TABS} tab="a" onTab={() => {}} name="Priya" organisation={{ name: 'Ezofis', onOpen }} />)
    fireEvent.click(screen.getByTitle('Switch organisation'))
    expect(onOpen).toHaveBeenCalled()
  })

  it('shows no line when there is no organisation name', () => {
    render(<PanelHeader tabs={TABS} tab="a" onTab={() => {}} name="Priya" />)
    expect(document.querySelector('.porg')).toBeNull()
  })
})

describe('Switch organisation', () => {
  afterEach(cleanup)

  it('lists the organisations, marks the current one and keeps Switch off until another is chosen', () => {
    render(<OrganisationSheet tenants={tenants} currentId="t1" onSwitch={vi.fn()} onClose={vi.fn()} />)
    expect(screen.getByText('Ezofis')).toBeTruthy()
    expect(screen.getByText(/current/)).toBeTruthy()
    expect((screen.getByText('Switch') as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByLabelText(/Contoso/))
    expect((screen.getByText('Switch') as HTMLButtonElement).disabled).toBe(false)
  })

  it('switches to the chosen organisation', async () => {
    const onSwitch = vi.fn().mockResolvedValue(undefined)
    render(<OrganisationSheet tenants={tenants} currentId="t1" onSwitch={onSwitch} onClose={vi.fn()} />)
    fireEvent.click(screen.getByLabelText(/Contoso/))
    fireEvent.click(screen.getByText('Switch'))
    await waitFor(() => expect(onSwitch).toHaveBeenCalledWith('t2'))
  })

  it('says why in plain words when the organisation refuses, and stays open', async () => {
    const onSwitch = vi.fn().mockRejectedValue(new SilentSignInError("Contoso (test) doesn't accept Microsoft sign-in for priya@example.com. Ask your EZOFIS administrator to set your login type to MS Entra ID there."))
    const onClose = vi.fn()
    render(<OrganisationSheet tenants={tenants} currentId="t1" onSwitch={onSwitch} onClose={onClose} />)
    fireEvent.click(screen.getByLabelText(/Contoso/))
    fireEvent.click(screen.getByText('Switch'))
    expect(await screen.findByText(/doesn't accept Microsoft sign-in/)).toBeTruthy()
    expect(onClose).not.toHaveBeenCalled()
    expect((screen.getByText('Switch') as HTMLButtonElement).disabled).toBe(false)
  })

  it('never shows technical text for an unexpected error', async () => {
    const onSwitch = vi.fn().mockRejectedValue(new TypeError('x is undefined'))
    render(<OrganisationSheet tenants={tenants} currentId="t1" onSwitch={onSwitch} onClose={vi.fn()} />)
    fireEvent.click(screen.getByLabelText(/Contoso/))
    fireEvent.click(screen.getByText('Switch'))
    expect(await screen.findByText("EZOFIS couldn't switch organisation. Please try again.")).toBeTruthy()
  })
})
