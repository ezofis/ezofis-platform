import { createFileRoute } from '@tanstack/react-router'
import NewAgentPage from '@/pages/agents/new/NewAgentPage'

export const Route = createFileRoute('/_app/agents/new/')({
  staticData: { pageTitle: 'New agent' },
  component: () => <NewAgentPage />,
})
