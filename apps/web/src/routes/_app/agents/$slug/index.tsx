import { createFileRoute, redirect } from '@tanstack/react-router'

export const Route = createFileRoute('/_app/agents/$slug/')({
  beforeLoad: ({ params }) => {
    throw redirect({
      params: { slug: params.slug, tab: 'overview' },
      to: '/agents/$slug/$tab',
    })
  },
})
