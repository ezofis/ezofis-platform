import { useQuery } from '@tanstack/react-query'
import { useMemo } from 'react'
import {
  getRepositoryItemVersions,
  VersionsApiError,
} from '@/api/v6/folder/versions'
import {
  familyFromApi,
  familyFromFileNames,
  type VersionFamily,
} from '../utils/versionFamily'

export type VersionSibling = {
  createdAtUtc?: null | string
  createdBy?: null | string
  fileName?: null | string
  fileSize?: null | number
  fileType?: null | string
  id?: null | string
  repositoryId?: null | string
}

export const versionFamilyQueryKey = (repositoryId: string, itemId: string) => [
  'repository-item-versions',
  repositoryId,
  itemId,
]

/**
 * The opened file's version family. Uses the API's stored version data; only when that endpoint
 * is missing (older API: 404/405 for the route) does it fall back to matching names among the
 * folder's files. An access error (401/403) is not "no metadata": nothing is shown then.
 */
export const useVersionFamily = ({
  enabled = true,
  fileName,
  itemId,
  repositoryId,
  siblings,
}: {
  enabled?: boolean
  fileName?: string
  itemId: string
  repositoryId: string
  siblings?: VersionSibling[]
}) => {
  const query = useQuery({
    enabled: Boolean(enabled && repositoryId && itemId),
    queryKey: versionFamilyQueryKey(repositoryId, itemId),
    staleTime: 30_000,
    queryFn: () => getRepositoryItemVersions(repositoryId, itemId),
    retry: (count, error) =>
      count < 1 &&
      !(
        error instanceof VersionsApiError &&
        [401, 403, 404, 405].includes(error.status)
      ),
  })

  const status =
    query.error instanceof VersionsApiError ? query.error.status : 0
  const endpointMissing =
    Boolean(query.error) && (status === 404 || status === 405)

  const family = useMemo<null | VersionFamily>(() => {
    if (query.data) {
      // The opened file must be in its own family; if the API could not say, use the fallback.
      if (query.data.versions.some((version) => version.id === itemId))
        return familyFromApi(query.data.baseFileName, query.data.versions)
    }
    if ((endpointMissing || (query.data && fileName)) && fileName && siblings) {
      return familyFromFileNames(
        { fileName, id: itemId, repositoryId },
        siblings,
      )
    }
    return query.data
      ? familyFromApi(query.data.baseFileName, query.data.versions)
      : null
  }, [endpointMissing, fileName, itemId, query.data, repositoryId, siblings])

  return {
    accessDenied: status === 401 || status === 403,
    error: endpointMissing ? null : query.error,
    family,
    isLoading: query.isLoading,
    refetch: query.refetch,
  }
}
