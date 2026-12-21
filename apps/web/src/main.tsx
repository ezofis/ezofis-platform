import { PublicClientApplication } from '@azure/msal-browser'
import '@/styles/index.css'
import '@/lib/tanstack-router/types'
import { MsalProvider } from '@azure/msal-react'
import { DirectionProvider, MantineProvider } from '@mantine/core'
import { PostHogErrorBoundary, PostHogProvider } from '@posthog/react'
// import '@/lib/react-scan/scan'
import { GoogleOAuthProvider } from '@react-oauth/google'
import { StrictMode } from 'react'
import ReactDOM from 'react-dom/client'
import TitleTooltips from '@/components/base/TitleTooltips'
import '@/lib/web-vitals/report'
import Toasts from '@/components/base/toast/Toasts'
import { redirectToClassicIfNeeded } from '@/lib/classic-gateway'
import theme from '@/lib/mantine/theme'
import { posthog } from '@/lib/posthog'
import TanstackQueryProvider from '@/lib/tanstack-query/Provider.tsx'
import TanstackRouterProvider from '@/lib/tanstack-router/Provider.tsx'
import { ThemeSync } from '@/lib/theme'
import cssVariablesResolver from '@/lib/theme/cssVariablesResolver'
import { installChunkReloadHandler } from './lib/chunk-reload'
import ForceLtrDirection from './lib/lingui/ForceLtrDirection'
import LingUiProvider from './lib/lingui/LingUiProvider'

// A tab opened before a deploy can no longer download page files: reload once to get the new build.
installChunkReloadHandler()

const googleClientId = import.meta.env?.VITE_GOOGLE_CLIENT_ID as string
const microsoftClientId = import.meta.env?.VITE_MSAL_CLIENT_ID_DEFAULT as string

// Last-resort screen, outside every provider, so plain HTML. It never shows the error text: the error is reported to
// PostHog (without its message) and the people who fix it see it there.
function PostHogErrorFallback() {
  return (
    <div className='p-6 text-center' role='alert'>
      <h2 className='text-lg font-bold'>Something went wrong.</h2>
      <p className='mt-2'>
        An unexpected error occurred. Please reload the page. If it keeps
        happening, tell your administrator.
      </p>
      <button
        className='mt-4 rounded border px-4 py-2'
        type='button'
        onClick={() => window.location.reload()}
      >
        Reload page
      </button>
    </div>
  )
}

// Hosts whose Azure app registration has the /msal-redirect URI added. On the
// others the site root stays the redirect URI, because Microsoft rejects any
// address that is not registered (AADSTS50011).
const MSAL_REDIRECT_PAGE_HOSTS = ['cloud.ezofis.com']

const msalRedirectUri = MSAL_REDIRECT_PAGE_HOSTS.includes(
  window.location.hostname,
)
  ? `${window.location.origin}/msal-redirect`
  : window.location.origin

const msalInstance = new PublicClientApplication({
  auth: {
    clientId: microsoftClientId,
    redirectUri: msalRedirectUri,
  },
})

const rootElement = document.getElementById('app')

// A public Classic link, or someone signed in to Classic only: go to Classic instead of rendering V6.
const leavingForClassic = redirectToClassicIfNeeded()

if (rootElement && !rootElement.innerHTML && !leavingForClassic) {
  const root = ReactDOM.createRoot(rootElement)
  root.render(
    <StrictMode>
      <PostHogProvider client={posthog}>
        <PostHogErrorBoundary fallback={PostHogErrorFallback}>
          <GoogleOAuthProvider clientId={googleClientId}>
            <MsalProvider instance={msalInstance}>
              <LingUiProvider>
                <DirectionProvider
                  detectDirection={false}
                  initialDirection='ltr'
                >
                  <ForceLtrDirection />
                  <MantineProvider
                    cssVariablesResolver={cssVariablesResolver}
                    defaultColorScheme='auto'
                    theme={theme}
                  >
                    <ThemeSync />
                    <Toasts />
                    <TitleTooltips />
                    <TanstackQueryProvider>
                      <TanstackRouterProvider />
                    </TanstackQueryProvider>
                  </MantineProvider>
                </DirectionProvider>
              </LingUiProvider>
            </MsalProvider>
          </GoogleOAuthProvider>
        </PostHogErrorBoundary>
      </PostHogProvider>
    </StrictMode>,
  )
}
