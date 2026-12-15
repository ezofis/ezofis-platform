import { createFileRoute } from '@tanstack/react-router'
import MonitoringPage from '@/pages/monitoring/MonitoringPage'

export const Route = createFileRoute('/_app/monitoring')({
  component: RouteComponent,
  staticData: {
    pageTitle: 'Live Monitoring',
  },
})

function RouteComponent() {
  return <MonitoringPage />
}
