// The sandbox tenant is named after its App with "-SB" added ("ezofis" / "ezofis-SB"); the API sets it
// (TenantEnvironment.SandboxName). These turn one name into the other for screens that show the paired tenant.

export const SANDBOX_NAME_SUFFIX = '-SB'

/** "ezofis-SB" → "ezofis"; other names come back trimmed. */
export const appTenantName = (name: string | null | undefined): string => {
  const n = (name ?? '').trim()
  return n.toUpperCase().endsWith(SANDBOX_NAME_SUFFIX)
    ? n.slice(0, -SANDBOX_NAME_SUFFIX.length).trimEnd()
    : n
}

/** "ezofis" → "ezofis-SB" (never "ezofis-SB-SB"). */
export const sandboxTenantName = (name: string | null | undefined): string => {
  const app = appTenantName(name)
  return app ? app + SANDBOX_NAME_SUFFIX : ''
}
