import { axiosV6 } from '@/api/axios'
import { getV6ApiErrorMessage } from '@/api/v6/auth'

export type GoLivePlan = 'Business' | 'Enterprise' | 'Starter'

export type MoveToAppPayload = {
  folders: string[]
  inviteEmails: string[]
  plan: GoLivePlan
  users: number
  workflows: string[]
}

export type PushKind = 'folder' | 'form' | 'workflow'

export type PushPreviewItem = {
  id: string
  isMain: boolean
  isNew: boolean
  kind: PushKind
  name: string
}

export type PushResult = {
  folders: number
  forms: number
  notes: string[]
  rows: number
  tables: number
  workflows: number
}

export type SandboxEnvironment = 'live' | 'sandbox'

export type SandboxStatus = {
  canSwitch: boolean
  deleteAfterUtc: string | null
  environment: SandboxEnvironment
  extensionDays: number
  extensionUsed: boolean
  goLiveRequestedAtUtc: string | null
  locked: boolean
  pairedTenantId: string | null
  subscriptionStatus: 'expired' | 'paid' | 'trial'
  tenantId: string
  tenantName: string
  trialDays: number
  trialDaysLeft: number | null
  trialEndsAtUtc: string | null
}

export type SandboxSwitchResponse = {
  environment: SandboxEnvironment
  login: {
    accessToken: string
    expiresIn: number
    tokenType: string
    userId: string
  }
  tenantId: string
  tenantName: string
}

export type TenantJob = {
  createdAtUtc: string
  error: string | null
  finishedAtUtc: string | null
  id: string
  kind: string
  progress: number
  status: 'done' | 'failed' | 'queued' | 'running'
  step: string | null
}

type Result<T> = { data: T | null; error: string }

const call = async <T>(
  method: 'GET' | 'POST',
  url: string,
  body?: unknown,
  fallback = 'Request failed',
): Promise<Result<T>> => {
  try {
    const { data } = await axiosV6({
      data: body === undefined ? undefined : JSON.stringify(body),
      method,
      skipCancellation: true,
      url,
    })
    return { data: data as T, error: '' }
  } catch (e: unknown) {
    const response = (e as { response?: { data?: unknown } })?.response
    return {
      data: null,
      error: getV6ApiErrorMessage(response?.data, fallback),
    }
  }
}

export const getSandboxStatus = () =>
  call<SandboxStatus>(
    'GET',
    '/sandbox/status',
    undefined,
    'Could not load sandbox status',
  )
export const extendTrial = () =>
  call<SandboxStatus>(
    'POST',
    '/sandbox/extend',
    {},
    'Could not extend the trial',
  )
export const moveToApp = (payload: MoveToAppPayload) =>
  call<TenantJob>(
    'POST',
    '/sandbox/move-to-app',
    payload,
    'Could not start Move to App',
  )
export const getMoveJob = () =>
  call<TenantJob | null>(
    'GET',
    '/sandbox/move-job',
    undefined,
    'Could not load progress',
  )
export const getPushPreview = (kind: PushKind, id: string) =>
  call<PushPreviewItem[]>(
    'GET',
    `/sandbox/push-preview?kind=${kind}&id=${encodeURIComponent(id)}`,
    undefined,
    'Could not check what will be sent',
  )
export type ItemState = 'changed' | 'new' | 'same'
export const getItemStates = (kind: PushKind) =>
  call<Record<string, ItemState>>(
    'GET',
    `/sandbox/item-states?kind=${kind}`,
    undefined,
    'Could not compare with App',
  )
export const pushToApp = (kind: PushKind, id: string) =>
  call<PushResult>('POST', '/sandbox/push', { id, kind }, 'Push to App failed')
export const switchEnvironment = () =>
  call<SandboxSwitchResponse>(
    'POST',
    '/sandbox/switch',
    {},
    'Could not switch environment',
  )
