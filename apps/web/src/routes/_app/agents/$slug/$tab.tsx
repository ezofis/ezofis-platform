import { createFileRoute } from '@tanstack/react-router'
import AgentDetailPage from '@/pages/agents/detail/AgentDetailPage'

export const Route = createFileRoute('/_app/agents/$slug/$tab')({
  component: RouteComponent,
  staticData: { pageTitle: 'Agent' },
})

function RouteComponent() {
  const { slug, tab } = Route.useParams()
  return <AgentDetailPage slug={slug} tab={tab} />
}
