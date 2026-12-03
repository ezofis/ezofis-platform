import authUserStore from '@/stores/authUserStore'
import { axiosV6 } from '../axios'
import { getV6ApiErrorMessage } from './auth'

export const ON_PREM_SHARE_PROVIDER_CODE = 'ONPREM_SHARE'

/** The API keeps a stored secret when it is sent back as this mask (ConnectorConfigSecrets.Mask). */
const SECRET_MASK = '********'

/** The saved settings, with secrets masked by the API. */
export interface OnPremShareConfig extends OnPremShareInput {
  /** True when the connector already has a password stored (shown masked). */
  hasPassword: boolean
}

/** What the On-premise share panel collects. Ports are the protocol defaults unless the path names one. */
export interface OnPremShareInput {
  backup: boolean
  domain: string
  encrypt: boolean
  impersonate: boolean
  password: string
  path: string
  protocol: ShareProtocol
  username: string
}

export type ShareProtocol = 'smb' | 'nas' | 'sftp' | 'ftp'

const tenantHeaders = () => {
  const tenantId = authUserStore.getState().session?.tenantId || ''
  return tenantId ? { 'X-Tenant-Id': tenantId } : undefined
}

/** Random key for "Protect documents". The API stores it encrypted; it never changes once a share is saved. */
const newEncryptionSecret = () => {
  const bytes = new Uint8Array(32)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

/** Trimmed, without invisible marks such as U+202A that Windows adds to a path copied from a folder's Security tab. */
export const cleanSharePath = (path: string) =>
  path.replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, '').trim()

const shareName = (input: OnPremShareInput) => {
  const path = cleanSharePath(input.path)
  return path.length > 80 ? `${path.slice(0, 77)}...` : path
}

/**
 * Saves the share as an ONPREM_SHARE connector (POST /api/connector, or PUT when it exists). The API encrypts the
 * password and the protection key. On update, an empty password and the key are sent masked so the stored values
 * are kept.
 */
export const saveOnPremShare = async (
  input: OnPremShareInput,
  connectorId?: string | null,
) => {
  const isUpdate = Boolean(connectorId)
  const config = {
    backup: input.backup,
    domain: input.impersonate ? input.domain.trim() : '',
    encrypt: input.encrypt,
    encryptionSecret: isUpdate ? SECRET_MASK : newEncryptionSecret(),
    impersonate: input.impersonate,
    password: !input.impersonate
      ? ''
      : input.password || (isUpdate ? SECRET_MASK : ''),
    path: cleanSharePath(input.path),
    protocol: input.protocol,
    username: input.impersonate ? input.username.trim() : '',
  }
  const body = {
    configJson: JSON.stringify(config),
    name: shareName(input),
    providerCode: ON_PREM_SHARE_PROVIDER_CODE,
  }

  try {
    if (isUpdate) {
      await axiosV6.put(`/connector/${connectorId}`, body, {
        headers: tenantHeaders(),
      })
      return { id: String(connectorId), name: body.name }
    }
    const { data } = await axiosV6.post('/connector', body, {
      headers: tenantHeaders(),
    })
    const id = String(data?.id ?? data?.Id ?? '')
    if (!id) throw new Error('missing id')
    return { id, name: String(data?.name ?? data?.Name ?? body.name) }
  } catch (error) {
    const data = (error as { response?: { data?: unknown } })?.response?.data
    throw new Error(getV6ApiErrorMessage(data, 'Could not save the share.'))
  }
}

const readBool = (value: unknown) => value === true || value === 'true'

const readProtocol = (value: unknown): ShareProtocol =>
  value === 'nas' || value === 'sftp' || value === 'ftp' ? value : 'smb'

/** Loads a saved share's settings (GET /api/connector/{id}); null when it cannot be read. */
export const getOnPremShare = async (
  connectorId: string,
): Promise<OnPremShareConfig | null> => {
  try {
    const { data } = await axiosV6.get(`/connector/${connectorId}`, {
      headers: tenantHeaders(),
    })
    const raw = data?.configJson ?? data?.ConfigJson
    const config = typeof raw === 'string' ? JSON.parse(raw) : (raw ?? {})
    return {
      backup: readBool(config.backup),
      domain: String(config.domain ?? ''),
      encrypt: readBool(config.encrypt),
      hasPassword: Boolean(config.password),
      impersonate: readBool(config.impersonate),
      password: '',
      path: String(config.path ?? ''),
      protocol: readProtocol(config.protocol),
      username: String(config.username ?? ''),
    }
  } catch {
    return null
  }
}

/** The folders a new storage link saves under: "EZOFIS" and the tenant's own folder. Null when it cannot be read. */
export const getStorageTenantFolder = async (): Promise<{
  root: string
  tenantFolder: string
} | null> => {
  try {
    const { data } = await axiosV6.get(
      '/repositories/storage-providers/tenant-folder',
      { headers: tenantHeaders() },
    )
    const tenantFolder = String(data?.tenantFolder ?? '')
    return tenantFolder
      ? { root: String(data?.root ?? 'EZOFIS'), tenantFolder }
      : null
  } catch {
    return null
  }
}
