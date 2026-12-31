import authUserStore from '../stores/authUserStore'
import { axiosV6 } from './axios'

export interface ConnectorPayload {
  filterBy: {
    filters: {
      condition: string
      criteria: string
      value: string
    }[]
    groupCondition: string
  }[]
  mode: string
}

/** Compares connector codes ignoring case and separators (ONE_DRIVE === onedrive) */
const normalizeConnectorCode = (value: unknown) =>
  String(value ?? '')
    .toUpperCase()
    .replace(/[\s_-]+/g, '')

export const getConnection = async (payload: ConnectorPayload) => {
  const _response = {
    error: '',
    payload: [] as any[],
  }

  try {
    const store = authUserStore.getState()
    const tenantId = store.session?.tenantId || ''

    const response = await axiosV6.get('/connector/all', {
      headers: {
        'X-Tenant-Id': tenantId,
      },
    })
    const { data, status } = response

    if (status !== 200) {
      throw new Error('invalid status code')
    }

    // Safely extract list from the response
    const extractData = (obj: any): any[] => {
      if (!obj) return []
      if (Array.isArray(obj)) return obj
      const inner = obj.data || obj.value || obj.items
      if (Array.isArray(inner)) return inner
      if (typeof obj === 'object') {
        for (const key in obj) {
          if (Array.isArray(obj[key])) return obj[key]
        }
      }
      return []
    }

    const allConnectors = typeof data === 'string' ? JSON.parse(data) : data
    const list = extractData(allConnectors)

    const normalized = list.map((item: any) => ({
      ...item,
      id: item.id ?? item.Id ?? item.connectorId ?? item.value,
      name:
        item.name ??
        item.Name ??
        item.connectorName ??
        item.externalAccountEmail ??
        '',
    }))

    // Apply client-side filtering based on payload criteria
    const connectorType = payload.filterBy?.[0]?.filters?.find(
      (f) => f.criteria === 'connectorType',
    )?.value
    const expectedCode = normalizeConnectorCode(connectorType)

    _response.payload = expectedCode
      ? normalized.filter((item: any) =>
          [
            item.providerCode,
            item.ProviderCode,
            item.connectorType,
            item.ConnectorType,
            item.provider,
            item.type,
          ].some((code) => {
            const norm = normalizeConnectorCode(code)
            if (!norm) return false
            if (norm === expectedCode) return true
            if (
              (expectedCode === 'SAP' || expectedCode === 'SAPXSUAA') &&
              (norm === 'SAP' || norm === 'SAPXSUAA')
            ) {
              return true
            }
            return false
          }),
        )
      : normalized
  } catch (e: any) {
    console.error(e)
    _response.error = 'error fetching connection'
  }

  return _response
}

export const addConnector = async (payload: any) => {
  const _response = {
    error: '',
    payload: '' as any,
  }

  try {
    const store = authUserStore.getState()
    const tenantId = store.session?.tenantId || ''

    const response = await axiosV6.post('/connector', payload, {
      headers: {
        'X-Tenant-Id': tenantId,
      },
    })
    const { data, status } = response

    if (status !== 201 && status !== 200) {
      throw new Error('invalid status code')
    }

    _response.payload = data
  } catch (e: any) {
    console.error(e)
    _response.error = 'error adding connection'
  }

  return _response
}

export interface AuthorizeOAuthPayload {
  name: string
  providerCode: OAuthProviderCode
  successRedirectUrl: string
  /** Settings saved on the new connector with the sign-in, e.g. a GCP bucket and prefix. */
  configJson?: string
  /** Existing connector to reconnect (keeps its id, so folders using it keep working). */
  connectorId?: string
  /** 'EmailIntake' for MailOwl: its Gmail / Outlook app comes from catalog.EmailIntakeProviders. */
  /** 'UserMailbox': the same sign-in, for a mailbox only its owner sees. */
  purpose?: 'EmailIntake' | 'UserMailbox'
}

export type OAuthProviderCode =
  | 'GMAIL'
  | 'OUTLOOK'
  | 'QUICKBOOKS'
  | 'XERO'
  | 'GOOGLE_DRIVE'
  | 'GOOGLE_SHEETS'
  | 'GCP'
  | 'ONEDRIVE'
  | 'SAP'
  | 'SAP_XSUAA'

const extractAuthorizeUrl = (data: unknown): string => {
  if (typeof data === 'string' && data.startsWith('http')) return data
  if (!data || typeof data !== 'object') return ''

  const obj = data as Record<string, unknown>
  const candidates = [
    obj.authorizationUrl,
    obj.authorizeUrl,
    obj.authUrl,
    obj.url,
    obj.redirectUrl,
    obj.value,
  ]

  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.startsWith('http')) {
      return candidate
    }
  }

  if (obj.data !== undefined) {
    return extractAuthorizeUrl(obj.data)
  }

  return ''
}

export const authorizeOAuth = async (payload: AuthorizeOAuthPayload) => {
  const _response = {
    error: '',
    payload: '' as string,
  }

  try {
    const store = authUserStore.getState()
    const tenantId = store.session?.tenantId || ''

    const response = await axiosV6.post('/connector/oauth/authorize', payload, {
      headers: {
        'X-Tenant-Id': tenantId,
      },
    })
    const { data, status } = response

    if (status !== 200 && status !== 201) {
      throw new Error('invalid status code')
    }

    const authorizeUrl = extractAuthorizeUrl(data)
    if (!authorizeUrl) {
      throw new Error('authorize url missing in response')
    }

    _response.payload = authorizeUrl
  } catch (e: any) {
    console.error(e)
    _response.error =
      e?.response?.data?.message ||
      e?.message ||
      'error authorizing oauth connector'
  }

  return _response
}

export interface ConnectorDetails {
  id: string
  createdAtUtc?: string
  createdBy?: string
  createdByEmail?: string
  externalAccountEmail?: string | null
  isDefault?: boolean
  isDeleted?: boolean
  modifiedAtUtc?: string
  modifiedBy?: string | null
  modifiedByEmail?: string
  name?: string
  oAuthStatus?: string
  providerCode?: string
  tenantId?: string
  tokenExpiresAtUtc?: string
}

export const getConnectorById = async (connectorId: string) => {
  const _response = {
    error: '',
    payload: null as ConnectorDetails | null,
  }

  try {
    const store = authUserStore.getState()
    const tenantId = store.session?.tenantId || ''

    const response = await axiosV6.get(`/connector/${connectorId}`, {
      headers: {
        'X-Tenant-Id': tenantId,
      },
    })
    const { data, status } = response

    if (status !== 200) {
      throw new Error('invalid status code')
    }

    const details =
      data?.data && typeof data.data === 'object' ? data.data : data

    if (!details?.id) {
      throw new Error('connector details missing')
    }

    _response.payload = details as ConnectorDetails
  } catch (e: any) {
    console.error(e)
    _response.error =
      e?.response?.data?.message ||
      e?.message ||
      'error fetching connector details'
  }

  return _response
}

export interface ConnectorStatusResponse {
  connectorId: string
  isConnected: boolean
  oAuthStatus: string
  providerCode: string
  externalAccountEmail?: string | null
  tokenExpiresAtUtc?: string
}

export const getConnectorStatus = async (connectorId: string) => {
  const _response = {
    error: '',
    payload: null as ConnectorStatusResponse | null,
  }

  try {
    const store = authUserStore.getState()
    const tenantId = store.session?.tenantId || ''

    const response = await axiosV6.get(`/connector/${connectorId}/status`, {
      headers: {
        'X-Tenant-Id': tenantId,
      },
    })
    const { data, status } = response

    if (status !== 200) {
      throw new Error('invalid status code')
    }

    const details =
      data?.data && typeof data.data === 'object' ? data.data : data

    _response.payload = details as ConnectorStatusResponse
  } catch (e: any) {
    console.error(e)
    _response.error =
      e?.response?.data?.error ||
      e?.response?.data?.message ||
      e?.message ||
      'error fetching connector status'
  }

  return _response
}

export interface GmailPushEnableResponse {
  email: string
  expirationUtc: string
  topicName: string
  historyId?: string
}

export const enableGmailPush = async (connectorId: string) => {
  const _response = {
    error: '',
    payload: null as GmailPushEnableResponse | null,
  }

  try {
    const store = authUserStore.getState()
    const tenantId = store.session?.tenantId || ''

    const response = await axiosV6.post(
      `/connector/${connectorId}/gmail-push/enable`,
      {},
      {
        headers: {
          'X-Tenant-Id': tenantId,
        },
      },
    )
    const { data, status } = response

    if (status !== 200 && status !== 201) {
      throw new Error('invalid status code')
    }

    const payload =
      data?.data && typeof data.data === 'object' ? data.data : data

    _response.payload = payload as GmailPushEnableResponse
  } catch (e: any) {
    console.error(e)
    _response.error =
      e?.response?.data?.error ||
      e?.response?.data?.message ||
      e?.message ||
      'error enabling gmail push'
  }

  return _response
}

export interface StorageConnectionTestResult {
  succeeded: boolean
  error?: string | null
}

/** Writes, reads back and deletes a small check file in the connector's cloud storage. */
export const testStorageConnection = async (
  storageProviderCode: string,
  storageConnectorId: string,
) => {
  const _response = {
    error: '',
    payload: null as StorageConnectionTestResult | null,
  }

  try {
    const store = authUserStore.getState()
    const tenantId = store.session?.tenantId || ''

    const response = await axiosV6.post(
      '/repositories/storage-providers/test',
      { storageConnectorId, storageProviderCode },
      { headers: { 'X-Tenant-Id': tenantId } },
    )
    _response.payload = response.data as StorageConnectionTestResult
  } catch (e: any) {
    console.error(e)
    _response.error =
      e?.response?.data?.error ||
      e?.response?.data?.message ||
      e?.message ||
      'error testing storage connection'
  }

  return _response
}

export interface GcpEzofisAccount {
  available: boolean
  email?: string | null
}

/**
 * EZOFIS's own Google service account for GCP buckets. When available, customers grant its email access to their
 * bucket instead of uploading a key file.
 */
export const getGcpEzofisAccount = async (): Promise<GcpEzofisAccount> => {
  try {
    const store = authUserStore.getState()
    const tenantId = store.session?.tenantId || ''
    const response = await axiosV6.get(
      '/repositories/storage-providers/gcp-account',
      { headers: { 'X-Tenant-Id': tenantId } },
    )
    const data = response.data as GcpEzofisAccount
    return {
      available: Boolean(data?.available && data.email),
      email: data?.email ?? null,
    }
  } catch {
    return { available: false, email: null }
  }
}

export const connectorApi = {
  addConnector,
  authorizeOAuth,
  enableGmailPush,
  testStorageConnection,
  getConnection,
  getConnectorById,
  getConnectorStatus,
  getGcpEzofisAccount,
}

export default connectorApi
