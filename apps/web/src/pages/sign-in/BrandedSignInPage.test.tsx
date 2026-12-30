// @vitest-environment jsdom
import { cleanup, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveSignInPath } from '@/lib/branding/session'
import { renderWithProviders } from '@/test-utils/renderWithProviders'
import BrandedSignInPage from './BrandedSignInPage'

const getBranding = vi.hoisted(() => vi.fn())

vi.mock('@/api/v6/branding', () => ({
  getBrandingByEncryptedName: getBranding,
  resolveBrandingFromResponse: () => ({ name: 'Acme', tenantId: 't1' }),
}))
vi.mock('@/pages/sign-in/components/SignInForm', () => ({
  default: () => <div>sign-in form</div>,
}))
vi.mock('@/layouts/auth/components/ThemeSwitcher', () => ({
  default: () => null,
}))

afterEach(() => {
  cleanup()
  sessionStorage.clear()
})

describe('BrandedSignInPage', () => {
  it('does not remember a mistyped address as the sign-in page', async () => {
    getBranding.mockResolvedValue({ data: null, error: 'Not found' })

    renderWithProviders(<BrandedSignInPage encryptedName='no-such-page' />)

    await screen.findByText('Page not found')
    expect(resolveSignInPath()).toBe('/sign-in')
  })

  it('remembers a real branded sign-in link', async () => {
    getBranding.mockResolvedValue({ data: {}, error: null })

    renderWithProviders(<BrandedSignInPage encryptedName='acme' />)

    await screen.findByText('sign-in form')
    await waitFor(() => expect(resolveSignInPath()).toBe('/acme'))
  })
})
