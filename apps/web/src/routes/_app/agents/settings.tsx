import { createFileRoute } from '@tanstack/react-router'
import AgentsStubPage from '@/pages/agents/AgentsStubPage'

// Stub: the Agent Builder settings page arrives in a later slice.
export const Route = createFileRoute('/_app/agents/settings')({
  staticData: { pageTitle: 'Agent Builder settings' },
  component: () => <AgentsStubPage title='Agent Builder settings' />,
})
