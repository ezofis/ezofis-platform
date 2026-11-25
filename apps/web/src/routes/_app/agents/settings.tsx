import { createFileRoute, redirect } from '@tanstack/react-router'

// The Agent Builder settings live in Settings; this address opens that page.
export const Route = createFileRoute('/_app/agents/settings')({
  staticData: { pageTitle: 'Agent Builder settings' },
  beforeLoad: () => {
    throw redirect({ search: { page: 'agent-builder' }, to: '/settings' })
  },
})
