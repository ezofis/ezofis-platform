import { useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'

/** After any path: a draft on the detail page, never live. */
const useGoToDraft = () => {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  return (slug: string) => {
    queryClient.invalidateQueries({ queryKey: ['agents-overview'] })
    navigate({ params: { slug, tab: 'overview' }, to: '/agents/$slug/$tab' })
  }
}

export default useGoToDraft
