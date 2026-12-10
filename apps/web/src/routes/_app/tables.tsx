import { createFileRoute } from '@tanstack/react-router'
import TablesPage from '@/pages/tables/TablesPage'

export const Route = createFileRoute('/_app/tables')({
  component: RouteComponent,
  staticData: {
    pageTitle: 'Tables',
  },
})

function RouteComponent() {
  return <TablesPage />
}
