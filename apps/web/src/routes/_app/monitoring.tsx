import { createFileRoute } from '@tanstack/react-router'
import MonitoringPage from '@/pages/monitoring/MonitoringPage'

export const Route = createFileRoute('/_app/monitoring')({
  component: RouteComponent,
  staticData: {
    pageTitle: 'Monitoring',
  },
})

function RouteComponent() {
  return <MonitoringPage />
}
