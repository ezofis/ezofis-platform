/** The API's answer when the caller's workspace was deleted or deactivated. */
export function isTenantUnavailable(status?: number, data?: unknown): boolean {
  return (
    status === 404 &&
    (data as { code?: unknown } | null | undefined)?.code ===
      'TENANT_UNAVAILABLE'
  )
}
