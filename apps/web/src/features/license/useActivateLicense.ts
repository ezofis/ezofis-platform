import type { AxiosError } from 'axios'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { getV6ApiErrorMessage } from '@/api/v6/auth'
import useSandboxStore from '@/features/sandbox/useSandboxStore'
import { applyLicenseKey, licenseQueryKey, type UpgradeResult } from './api'

/**
 * Activates a license key in one step (no review screen) and refreshes everything that depends on the plan:
 * the license queries, the trial chip / lock and whether Create sandbox shows.
 */
const useActivateLicense = (onActivated?: (r: UpgradeResult) => void) => {
  const queryClient = useQueryClient()
  const reloadSandbox = useSandboxStore((s) => s.load)

  const mutation = useMutation({
    mutationFn: (code: string) => applyLicenseKey({ code: code.trim() }),
    onSuccess: (r) => {
      queryClient.setQueryData(licenseQueryKey, r.license)
      void queryClient.invalidateQueries({ queryKey: ['license'] })
      void queryClient.invalidateQueries({
        queryKey: ['settings', 'license-summary'],
      })
      void reloadSandbox()
      onActivated?.(r)
    },
  })

  const errorText = (fallback: string) =>
    mutation.error
      ? getV6ApiErrorMessage(
          (mutation.error as AxiosError).response?.data,
          fallback,
        )
      : null

  return { ...mutation, errorText }
}

export default useActivateLicense
