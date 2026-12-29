import { useCurrentLicense } from '@/features/license/api'

/** Own AI models come with an Enterprise license that is active or in grace; the API enforces the same. */
export default function useOwnModelsAllowed(enabled: boolean) {
  const { data, isLoading } = useCurrentLicense(enabled)
  return {
    allowed:
      data?.plan === 'ENTERPRISE' &&
      (data.status === 'ACTIVE' || data.status === 'GRACE'),
    loading: enabled && isLoading,
  }
}
