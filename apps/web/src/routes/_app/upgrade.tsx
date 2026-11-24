import { createFileRoute } from '@tanstack/react-router'
import UpgradePage from '@/pages/upgrade/UpgradePage'

export const Route = createFileRoute('/_app/upgrade')({
  component: RouteComponent,
  staticData: {
    pageTitle: 'Upgrade',
  },
})

function RouteComponent() {
  return <UpgradePage />
}
