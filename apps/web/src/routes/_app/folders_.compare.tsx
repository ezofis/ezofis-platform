import { createFileRoute } from '@tanstack/react-router'
import DocumentComparePage from '@/pages/folders/compare/DocumentComparePage'

type CompareSearch = {
  /** Folder tree node to return to. */
  folderId?: string
  /** The document the comparison was opened from (Back to Document). */
  itemId: string
  left: string
  repositoryId: string
  right: string
}

const text = (value: unknown) => (typeof value === 'string' ? value : '')

export const Route = createFileRoute('/_app/folders_/compare')({
  component: RouteComponent,
  staticData: {
    pageTitle: 'Folders',
  },
  validateSearch: (search: Record<string, unknown>): CompareSearch => ({
    folderId: text(search.folderId) || undefined,
    itemId: text(search.itemId),
    left: text(search.left),
    repositoryId: text(search.repositoryId),
    right: text(search.right),
  }),
})

function RouteComponent() {
  const search = Route.useSearch()
  return <DocumentComparePage {...search} />
}
