import { createFileRoute, redirect } from '@tanstack/react-router'
import NewAgentPage, {
  type NewAgentMode,
} from '@/pages/agents/new/NewAgentPage'

const MODES = ['template', 'blank', 'import']

export const Route = createFileRoute('/_app/agents/new/$mode')({
  component: RouteComponent,
  staticData: { pageTitle: 'New agent' },
  beforeLoad: ({ params }) => {
    if (!MODES.includes(params.mode)) throw redirect({ to: '/agents/new' })
  },
})

function RouteComponent() {
  const { mode } = Route.useParams()
  return <NewAgentPage mode={mode as NewAgentMode} />
}
