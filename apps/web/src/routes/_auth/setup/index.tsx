import { createFileRoute } from '@tanstack/react-router'
import AccountCreationPage from '@/pages/account-creation/AccountCreationPage'

export const Route = createFileRoute('/_auth/setup/')({
  component: RouteComponent,
  staticData: {
    pageTitle: 'Complete Setup',
  },
})

function RouteComponent() {
  return <AccountCreationPage />
}
