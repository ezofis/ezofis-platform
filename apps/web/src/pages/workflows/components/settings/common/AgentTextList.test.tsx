// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderWithProviders } from '@/test-utils/renderWithProviders'
import AgentTextList from './AgentTextList'
import { SectionsFlat } from './SettingsSection'

vi.mock('@/api/axios', () => ({ axiosV6: {} }))
vi.mock('@iconify/react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@iconify/react')>()),
  Icon: () => <span />,
}))

afterEach(cleanup)

const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } })

describe('AgentTextList in the Agents tabs (flat sections)', () => {
  it('shows the add form when there are no skills and adds an on-demand skill', () => {
    const onChange = vi.fn()
    renderWithProviders(
      <SectionsFlat.Provider value>
        <AgentTextList items={[]} kind='skill' onChange={onChange} />
      </SectionsFlat.Provider>,
    )
    const submit = screen.getByTestId('agent-skill-submit')
    expect(submit).toHaveProperty('disabled', true)

    type('Skill name', 'Contracts in another language')
    type('When to use it', 'The contract is not in English')
    type('Steps', '1. Translate the key clauses')
    expect(submit).toHaveProperty('disabled', false)
    fireEvent.click(submit)

    expect(onChange).toHaveBeenCalledTimes(1)
    const [items] = onChange.mock.calls[0]
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      body: '1. Translate the key clauses',
      description: 'The contract is not in English',
      enabled: true,
      mode: 'on_demand',
      name: 'Contracts in another language',
    })
  })

  it('adds a rule that applies on every run, without a "when" field', () => {
    const onChange = vi.fn()
    renderWithProviders(
      <SectionsFlat.Provider value>
        <AgentTextList items={[]} kind='rule' onChange={onChange} />
      </SectionsFlat.Provider>,
    )
    expect(screen.queryByLabelText('When to use it')).toBeNull()
    type('Rule name', 'Never guess a date')
    type('The rule', 'Send it to a person.')
    fireEvent.click(screen.getByTestId('agent-rule-submit'))
    expect(onChange.mock.calls[0][0][0]).toMatchObject({
      mode: 'always',
      name: 'Never guess a date',
    })
  })

  it('keeps the plain list outside the Agents tabs', () => {
    renderWithProviders(
      <AgentTextList items={[]} kind='skill' onChange={vi.fn()} />,
    )
    expect(screen.queryByTestId('agent-skill-form')).toBeNull()
    expect(screen.getByText('+ Add skill')).toBeTruthy()
  })
})
