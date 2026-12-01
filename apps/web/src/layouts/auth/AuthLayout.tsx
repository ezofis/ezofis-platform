import type { ReactNode } from 'react'
import { useRouterState, useSearch } from '@tanstack/react-router'
import { useIsMobile } from '@/pages/mobile'
import {
  useWhiteLabelDocumentTitle,
  WHITE_LABEL_TITLES,
} from '@/utils/whiteLabel'
import AuthFooter from './components/AuthFooter'
import AuthHeader from './components/AuthHeader'
import Features from './components/Features'
import Hero from './components/hero/Hero'

interface Props {
  children?: ReactNode
}

const AuthLayout = ({ children }: Props) => {
  // The page that is on screen, not the one being opened: the URL changes before the next page has loaded, and the layout
  // used to switch to the split one with the side feature panels for that moment (e.g. Complete setup to Personalize).
  const currentPath = useRouterState({
    select: (state) => (state.resolvedLocation ?? state.location).pathname,
  })
  const search: Record<string, unknown> = useSearch({ strict: false }) as any
  const isMobile = useIsMobile()
  const pathname = currentPath.replace(/\/$/, '')
  const isResetPassword =
    pathname === '/account-creation' || pathname === '/setup'

  useWhiteLabelDocumentTitle(WHITE_LABEL_TITLES[pathname] ?? 'Account')

  const shareToken =
    typeof search?.shareToken === 'string' ? search.shareToken : ''
  const inviteToken =
    typeof search?.inviteToken === 'string' ? search.inviteToken : ''
  const redirect =
    typeof search?.redirect === 'string'
      ? search.redirect
      : typeof search?.redirectTo === 'string'
        ? search.redirectTo
        : ''

  // Share + sign-request flows: centered form only (no marketing Hero).
  const isCenteredAuth =
    isResetPassword ||
    Boolean(shareToken) ||
    Boolean(inviteToken) ||
    search?.auth === 'otp' ||
    redirect.includes('/sign-request/')

  if (isMobile) {
    return (
      <div className='h-dvh overflow-hidden bg-surface-primary'>{children}</div>
    )
  }

  if (isCenteredAuth) {
    return (
      <div className='flex h-dvh max-h-dvh flex-col justify-between overflow-hidden bg-surface p-4 sm:px-8 sm:py-6'>
        <AuthHeader />
        {/* my-auto (not items-center) keeps tall content scrollable from its top. */}
        <div className='flex min-h-0 flex-1 justify-center overflow-y-auto py-2 sm:py-4'>
          <div className='my-auto w-full max-w-115'>{children}</div>
        </div>
        <AuthFooter />
      </div>
    )
  }

  return (
    <div className='grid min-h-svh grid-cols-1 xl:grid-cols-2'>
      <div className='relative bg-surface p-6'>
        <AuthHeader />
        <div
          className='flex items-center justify-center py-10 xl:py-24'
          style={{ minHeight: 'calc(100dvh - 120px)' }}
        >
          <div className='w-105'>{children}</div>
        </div>
        <AuthFooter />
      </div>

      <div className='col-span-1 hidden items-center justify-center bg-surface-muted p-6 xl:flex'>
        <div className='flex size-full w-124 flex-col items-center justify-center'>
          <Hero />
          <Features />
        </div>
      </div>
    </div>
  )
}

AuthLayout.displayName = 'AuthLayout'
export default AuthLayout
