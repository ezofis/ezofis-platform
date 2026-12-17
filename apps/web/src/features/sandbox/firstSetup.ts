import type { SandboxEnvironment, SandboxStatus } from '@/features/sandbox/api'
import { isAdminRole } from '@/utils/sessionPermissions'

/**
 * First-run setup (users.Configuration): 0 = pending, 1 = done, 2 = put off for later.
 * - An App without a sandbox (Sandbox not picked at sign-up): the chosen setup (AP or DMS) opens straight away and the
 *   other pages stay locked until it is done.
 * - The Sandbox, and an App that has a sandbox (Sandbox picked): nothing is locked; admins are asked once with a popup,
 *   and can put it off.
 */
export const CONFIGURATION_POSTPONED_MESSAGE = 'configuration:postponed'

const WORKSPACE_ENV_KEY = 'ezofis.workspaceEnv'

/** Whether the setup can be put off here: in the Sandbox, and in an App that has a sandbox (Sandbox was picked). */
export type SetupMode = 'optional' | 'required'

type Configuration = null | number | string | undefined

export const setupModeOf = (
  status:
    | null
    | Pick<SandboxStatus, 'canSwitch' | 'environment' | 'pairedTenantId'>
    | undefined,
): SetupMode | undefined => {
  if (!status) return undefined
  return status.environment === 'sandbox' ||
    Boolean(status.pairedTenantId) ||
    status.canSwitch
    ? 'optional'
    : 'required'
}

/** Remembers this tenant's setup mode, so a reload knows whether to lock before /sandbox/status answers. */
export const rememberWorkspaceEnv = (
  tenantId: null | string | undefined,
  environment: SandboxEnvironment | undefined,
  mode?: SetupMode,
) => {
  if (!tenantId || !environment) return
  try {
    localStorage.setItem(
      WORKSPACE_ENV_KEY,
      JSON.stringify({ environment, mode, tenantId }),
    )
  } catch {
    // private mode: the mode is known once /sandbox/status answers
  }
}

/** The setup mode remembered for this tenant, or undefined when unknown. */
export const knownSetupMode = (
  tenantId: null | string | undefined,
): SetupMode | undefined => {
  if (!tenantId) return undefined
  try {
    const raw = localStorage.getItem(WORKSPACE_ENV_KEY)
    if (!raw) return undefined
    const parsed = JSON.parse(raw) as { mode?: SetupMode; tenantId?: string }
    if (String(parsed?.tenantId) !== String(tenantId)) return undefined
    return parsed.mode === 'optional' || parsed.mode === 'required'
      ? parsed.mode
      : undefined
  } catch {
    return undefined
  }
}

export const isSetupPending = (configuration: Configuration) =>
  String(configuration) === '0'

export const isSetupPostponed = (configuration: Configuration) =>
  String(configuration) === '2'

/** A pending setup locks navigation unless it is optional here (an unknown mode counts as locked). */
export const locksUntilSetup = (
  configuration: Configuration,
  mode: SetupMode | undefined,
) => isSetupPending(configuration) && mode !== 'optional'

/**
 * The "Set up … in your App / Sandbox?" popup: admins where the setup is optional, trial not ended. Asked only while
 * the setup is pending. Either answer saves it (Do it later puts it off), and a put-off setup is never asked again.
 */
export const shouldAskFirstSetup = ({
  configuration,
  locked,
  mode,
  role,
}: {
  configuration: Configuration
  locked?: boolean
  mode: SetupMode | undefined
  role?: null | string
}) =>
  mode === 'optional' &&
  isSetupPending(configuration) &&
  isAdminRole(role) &&
  !locked

/** "Set up Accounts Payable" entries (App or Sandbox): admins, while the setup is pending (optional mode) or put off. */
export const canOfferApSetup = ({
  configuration,
  environment,
  mode,
  role,
}: {
  configuration: Configuration
  environment: SandboxEnvironment | undefined
  mode: SetupMode | undefined
  role?: null | string
}) =>
  Boolean(environment) &&
  isAdminRole(role) &&
  (isSetupPostponed(configuration) ||
    (mode === 'optional' && isSetupPending(configuration)))
