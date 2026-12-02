import type { SandboxEnvironment } from '@/features/sandbox/api'
import { isAdminRole } from '@/utils/sessionPermissions'

/**
 * First-run setup (users.Configuration): 0 = pending, 1 = done, 2 = put off for later (App only).
 * The Sandbox stays locked until the setup is done; the App never locks, and admins are asked once.
 */
export const CONFIGURATION_POSTPONED_MESSAGE = 'configuration:postponed'

const WORKSPACE_ENV_KEY = 'ezofis.workspaceEnv'

type Configuration = null | number | string | undefined

/** Remembers whether this tenant is the App or the Sandbox, so a reload knows it before /sandbox/status answers. */
export const rememberWorkspaceEnv = (
  tenantId: null | string | undefined,
  environment: SandboxEnvironment | undefined,
) => {
  if (!tenantId || !environment) return
  try {
    localStorage.setItem(
      WORKSPACE_ENV_KEY,
      JSON.stringify({ environment, tenantId }),
    )
  } catch {
    // private mode: the env is known once /sandbox/status answers
  }
}

/** The environment remembered for this tenant, or undefined when unknown. */
export const knownWorkspaceEnv = (
  tenantId: null | string | undefined,
): SandboxEnvironment | undefined => {
  if (!tenantId) return undefined
  try {
    const raw = localStorage.getItem(WORKSPACE_ENV_KEY)
    if (!raw) return undefined
    const parsed = JSON.parse(raw) as {
      environment?: SandboxEnvironment
      tenantId?: string
    }
    if (String(parsed?.tenantId) !== String(tenantId)) return undefined
    return parsed.environment === 'live' || parsed.environment === 'sandbox'
      ? parsed.environment
      : undefined
  } catch {
    return undefined
  }
}

export const isSetupPending = (configuration: Configuration) =>
  String(configuration) === '0'

export const isSetupPostponed = (configuration: Configuration) =>
  String(configuration) === '2'

/** A pending setup locks navigation everywhere except the App (an unknown environment counts as locked). */
export const locksUntilSetup = (
  configuration: Configuration,
  environment: SandboxEnvironment | undefined,
) => isSetupPending(configuration) && environment !== 'live'

/** The App's "Set up Accounts Payable in your App?" popup: admins, setup still pending, trial not ended. */
export const shouldAskFirstSetup = ({
  configuration,
  environment,
  locked,
  role,
}: {
  configuration: Configuration
  environment: SandboxEnvironment | undefined
  locked?: boolean
  role?: null | string
}) =>
  environment === 'live' &&
  isSetupPending(configuration) &&
  isAdminRole(role) &&
  !locked

/** "Set up Accounts Payable" entries in the App: admins, while the setup is pending or put off. */
export const canOfferApSetup = ({
  configuration,
  environment,
  role,
}: {
  configuration: Configuration
  environment: SandboxEnvironment | undefined
  role?: null | string
}) =>
  environment === 'live' &&
  isAdminRole(role) &&
  (isSetupPending(configuration) || isSetupPostponed(configuration))
