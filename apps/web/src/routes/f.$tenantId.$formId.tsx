import { createFileRoute } from '@tanstack/react-router'
import PublicFormPage from '@/pages/form-link/PublicFormPage'

type PublicFormSearch = {
  embed?: string
  k?: string
  title?: string
}

/** The router turns values like 1 into numbers; read those as they are in the address. */
const asText = (value: unknown, name: string) => {
  if (typeof value === 'string') return value
  if (value === undefined || value === null) return undefined
  return (
    new URLSearchParams(globalThis.location?.search).get(name) ?? String(value)
  )
}

/** A form's shared link (no EZOFIS sign-in). Embed code opens it with embed=1. */
export const Route = createFileRoute('/f/$tenantId/$formId')({
  component: RouteComponent,
  staticData: {
    pageTitle: 'Form',
  },
  validateSearch: (search: Record<string, unknown>): PublicFormSearch => ({
    embed: asText(search.embed, 'embed'),
    k: asText(search.k, 'k'),
    title: asText(search.title, 'title'),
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
