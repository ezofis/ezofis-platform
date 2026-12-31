// @vitest-environment jsdom
//
// The "what this sets up" popup: it lists only what the server says will be created, and says when a copy is empty.
import { cleanup, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SystemTemplate } from '@/api/v6/templates'
import { renderWithProviders } from '@/test-utils/renderWithProviders'
import TemplatePreview from './TemplatePreview'

const api = vi.hoisted(() => ({ getTemplatePlan: vi.fn() }))
vi.mock('@/api/v6/templates', () => api)
vi.mock('@/components/base/icon/Icon', () => ({ default: () => null }))

const template: SystemTemplate = {
  category: 'Finance',
  description: 'Matches invoices to purchase orders.',
  icon: 'receipt',
  id: 'ap',
  module: 'workflows',
  strip: 'Upload → Approver',
  tags: ['PO Master Table'],
  title: 'Accounts Payable',
}

const show = () =>
  renderWithProviders(
    <TemplatePreview
      template={template}
      useLabel='Use workflow template'
      onClose={vi.fn()}
      onUse={vi.fn()}
    />,
  )

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('TemplatePreview', () => {
  it('says a template without a saved design gives an empty draft', async () => {
    api.getTemplatePlan.mockResolvedValue({
      hasDesign: false,
      items: [{ key: 'main', kind: 'workflow', name: 'Accounts Payable' }],
    })
    show()

    expect(await screen.findByText(/no saved design yet/)).toBeTruthy()
    expect(screen.getByText('Suggested setup')).toBeTruthy()
    expect(screen.queryByText('PO Master Table')).toBeNull()
  })

  it('says a saved design is published when it is used', async () => {
    api.getTemplatePlan.mockResolvedValue({
      hasDesign: true,
      items: [
        { key: 'main', kind: 'workflow', name: 'Accounts Payable' },
        { key: 'form', kind: 'form', name: 'Accounts Payable' },
      ],
    })
    show()

    expect(await screen.findByText(/published right away/)).toBeTruthy()
    expect(screen.getByText('Form')).toBeTruthy()
  })
})
