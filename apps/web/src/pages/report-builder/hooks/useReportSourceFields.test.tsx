// @vitest-environment jsdom
import { i18n } from '@lingui/core'
import { I18nProvider } from '@lingui/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import useReportSourceFields from './useReportSourceFields'

vi.mock('@/api/form/form', () => ({
  default: {
    getFormDataById: vi.fn().mockResolvedValue({
      data: {
        formJson: {
          panels: [
            { fields: [{ id: 'f1', label: 'Status', type: 'SHORT_TEXT' }] },
          ],
        },
      },
    }),
  },
}))

i18n.loadAndActivate({ locale: 'en', messages: {} })

const wrapper = ({ children }: { children: ReactNode }) => (
  <I18nProvider i18n={i18n}>
    <QueryClientProvider client={new QueryClient()}>
      {children}
    </QueryClientProvider>
  </I18nProvider>
)

describe('useReportSourceFields', () => {
  it('offers the request columns, without repeating a form field', async () => {
    const { result } = renderHook(
      () => useReportSourceFields('form-1', 'Workflow', 'wf-1'),
      { wrapper },
    )

    await waitFor(() => expect(result.current.fields.length).toBeGreaterThan(0))

    expect(result.current.fields.map((f) => f.id)).toEqual([
      'requestNo',
      'stage',
      'f1',
    ])
  })
})
