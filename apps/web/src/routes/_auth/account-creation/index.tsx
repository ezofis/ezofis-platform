import { createFileRoute } from '@tanstack/react-router'
import AccountCreationPage from '@/pages/account-creation/AccountCreationPage'
import { AdaptiveScreen, CompleteSetupScreen } from '@/pages/mobile'

export const Route = createFileRoute('/_auth/account-creation/')({
  component: RouteComponent,
  staticData: {
    pageTitle: 'Account Creation',
  },
})

function RouteComponent() {
  return (
    <AdaptiveScreen
      mobile={<CompleteSetupScreen />}
      web={<AccountCreationPage />}
    />
  )
}
