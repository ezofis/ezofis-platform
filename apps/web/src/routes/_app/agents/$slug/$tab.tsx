import { createFileRoute } from '@tanstack/react-router'
import AgentsStubPage from '@/pages/agents/AgentsStubPage'

// Stub: the detail shell and tabs (overview, instructions, skills, tables,
// checks, tools, versions, evaluation, use) arrive in later slices.
export const Route = createFileRoute('/_app/agents/$slug/$tab')({
  component: RouteComponent,
  staticData: { pageTitle: 'Agent' },
})

function RouteComponent() {
  const { slug } = Route.useParams()
  return <AgentsStubPage title={slug} />
}
