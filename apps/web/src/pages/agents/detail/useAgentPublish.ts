import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  getPublishReadiness,
  publishAgentVersion,
  readinessKey,
} from '@/api/v6/agentReadiness'

/**
 * Publish readiness of one agent plus the publish call. The gate bar and the
 * header's Publish button both use it; they share one cached readiness answer,
 * so this costs no extra request.
 */
export default function useAgentPublish(
  slug: string,
  onPublished?: () => void,
) {
  const client = useQueryClient()
  const readiness = useQuery({
    queryKey: readinessKey(slug),
    retry: false,
    queryFn: () => getPublishReadiness(slug),
  })
  const publish = useMutation({
    mutationFn: (versionId: string) => publishAgentVersion(versionId),
    onSettled: async () => {
      await client.invalidateQueries({ queryKey: readinessKey(slug) })
    },
    onSuccess: () => onPublished?.(),
  })
  return { publish, readiness }
}
