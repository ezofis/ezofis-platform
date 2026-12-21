import { axiosV6 } from '@/api/axios'
import { getV6ApiErrorMessage } from '@/api/v6/auth'

/** What a push can include: a table (Settings > Tables) goes along with the workflow that reads it, never by itself. */
export type PushItemKind = 'table' | PushKind

export type PushKind = 'folder' | 'form' | 'workflow'

export type PushPreviewItem = {
  id: string
  isMain: boolean
  isNew: boolean
  kind: PushItemKind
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
  /** False only in an older sign-up sandbox that has no App yet (Push everything to App creates it). */
  appSetUp: boolean
  /** App without a sandbox yet (open trial or paid plan). */
  canCreateSandbox: boolean
  canSwitch: boolean
  /** Setup picked at Activate: "ap" (Agentic Workflow) or "dms" (AI Document Management); null when unknown. */
  chosenSetup?: 'ap' | 'dms' | null
  deleteAfterUtc: string | null
  environment: SandboxEnvironment
  extensionDays: number
  extensionUsed: boolean
  /** Unpaid App on the 7-day trial (the trial IS the App). */
  isTrial: boolean
  locked: boolean
  /** App with a sandbox whose own setup is not finished: sign-in opens the sandbox. */
  openSandboxFirst?: boolean
  pairedTenantId: string | null
  plan: null | string
  /** Sandbox made at sign-up with no App yet: Push everything to App creates the App (go live). Its trial is not shown. */
  preLive?: boolean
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
export const createSandbox = () =>
  call<TenantJob>(
    'POST',
    '/sandbox/create',
    {},
    'Could not start creating the sandbox',
  )
export const getSandboxJob = () =>
  call<TenantJob | null>(
    'GET',
    '/sandbox/job',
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
/** Push everything to App: new / changed counts per kind, compared with App. */
export type PushAllPreview = {
  changedFolders: number
  changedForms: number
  changedWorkflows: number
  newFolders: number
  newForms: number
  newWorkflows: number
}
export const getPushAllPreview = () =>
  call<PushAllPreview>(
    'GET',
    '/sandbox/push-all-preview',
    undefined,
    'Could not compare the sandbox with App',
  )
export const pushAllToApp = () =>
  call<PushResult>('POST', '/sandbox/push-all', {}, 'Push to App failed')
/** Go live: first push of a sign-up sandbox creates the App in the background. Poll getSandboxJob. */
export const goLive = () =>
  call<TenantJob>('POST', '/sandbox/go-live', {}, 'Could not create your App')
export const switchEnvironment = () =>
  call<SandboxSwitchResponse>(
    'POST',
    '/sandbox/switch',
    {},
    'Could not switch environment',
  )
