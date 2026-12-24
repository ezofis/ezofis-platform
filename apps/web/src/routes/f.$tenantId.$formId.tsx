import { createFileRoute } from '@tanstack/react-router'
import PublicFormPage from '@/pages/form-link/PublicFormPage'

type PublicFormSearch = {
  embed?: string
  k?: string
  title?: string
}

/** A form's shared link (no sign-in). Embed code opens it with embed=1. */
export const Route = createFileRoute('/f/$tenantId/$formId')({
  component: RouteComponent,
  staticData: {
    pageTitle: 'Form',
  },
  validateSearch: (search: Record<string, unknown>): PublicFormSearch => ({
    embed: typeof search.embed === 'string' ? search.embed : undefined,
    k: typeof search.k === 'string' ? search.k : undefined,
    title: typeof search.title === 'string' ? search.title : undefined,
  }),
})

function RouteComponent() {
  const { formId, tenantId } = Route.useParams()
  const { embed, k, title } = Route.useSearch()
  return (
    <PublicFormPage
      embed={embed === '1'}
      formId={formId}
      key={`${tenantId}/${formId}/${k}`}
      linkKey={k || ''}
      showTitle={title !== '0'}
      tenantId={tenantId}
    />
  )
}
