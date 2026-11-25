import { createFileRoute } from '@tanstack/react-router'
import AgentsGuideLayout from '@/pages/agents/guide/AgentsGuideLayout'

export const Route = createFileRoute('/_app/agents')({
  component: AgentsGuideLayout,
})
