import { createFileRoute } from '@tanstack/react-router'
import AgentsListPage from '@/pages/agents/list/AgentsListPage'

export const Route = createFileRoute('/_app/agents/')({
  component: AgentsListPage,
  staticData: { pageTitle: 'Agents' },
})
