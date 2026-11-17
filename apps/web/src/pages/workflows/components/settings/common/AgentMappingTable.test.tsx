// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FormSchema } from '@/api/v6/agentMappingEditor'
import { renderWithProviders } from '@/test-utils/renderWithProviders'
import { flattenOutput } from '../../../utils/agentMapping'
import AgentMappingTable from './AgentMappingTable'

vi.mock('@/api/axios', () => ({ axiosV6: {} }))
vi.mock('@iconify/react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@iconify/react')>()),
  Icon: () => <span />,
}))

afterEach(cleanup)

const form: FormSchema = {
  agentFields: [],
  fields: [
    {
      computed: false,
      controlJsonId: 'c_vendor',
      kind: 'field',
      label: 'Vendor',
      optionsSource: 'none',
      required: true,
      type: 'SHORT_TEXT',
      valueType: 'text',
    },
    {
      computed: true,
      controlJsonId: 'c_total',
      kind: 'field',
      label: 'Total',
      optionsSource: 'none',
      required: false,
      type: 'CALCULATED',
      valueType: 'number',
    },
  ],
  formId: 'f1',
}
const outputs = flattenOutput({
  properties: { total: { type: 'number' }, vendor: { type: 'string' } },
  type: 'object',
})

const render = (
  mapping: Parameters<typeof AgentMappingTable>[0]['mapping'],
  onChange = vi.fn(),
  onProtectedChange = vi.fn(),
) =>
  renderWithProviders(
    <AgentMappingTable
      form={form}
      mapping={mapping}
      outputs={outputs}
      protectedFields={[]}
      skipCalculated
      onChange={onChange}
      onProtectedChange={onProtectedChange}
    />,
  )

describe('AgentMappingTable', () => {
  it('shows an empty hint', () => {
    render([])
    expect(screen.getByTestId('mapping-empty')).toBeTruthy()
  })

  it('says why a calculated field is not written and when a field left the form', () => {
    render([
      { controlJsonId: 'c_total', kind: 'field', path: 'total' },
      { controlJsonId: 'gone', kind: 'field', path: 'vendor' },
    ])
    expect(screen.getByText(/form calculates this field/)).toBeTruthy()
    expect(screen.getByText(/no longer on the form/)).toBeTruthy()
  })

  it('removes a row and marks a field protected', () => {
    const onChange = vi.fn()
    const onProtectedChange = vi.fn()
    render(
      [{ controlJsonId: 'c_vendor', kind: 'field', path: 'vendor' }],
      onChange,
      onProtectedChange,
    )
    expect(screen.getByText('Required on the form')).toBeTruthy()
    fireEvent.click(screen.getByLabelText(/Keep what is already there/))
    expect(onProtectedChange).toHaveBeenCalledWith(['c_vendor'])
    fireEvent.click(screen.getByLabelText('Remove row'))
    expect(onChange).toHaveBeenCalledWith([])
  })
})
