import authUserStore from '../stores/authUserStore'
import { axiosV6 } from './axios'

export type StorageSwitchFailure = {
  error: string
  fileName: string
  itemId: string
}

export type StorageSwitchPreview = {
  activeSwitch?: StorageSwitchStatus | null
  currentProviderCode: string
  draftCount: number
  estimatedSeconds: number
  fileCount: number
  nothingToDo: boolean
  repositoryId: string
  targetProviderCode: string
  totalBytes: number
}

export type StorageSwitchStatus = {
  completedAtUtc?: string | null
  createdAtUtc: string
  doneBytes: number
  doneFiles: number
  failedFiles: number
  failures: StorageSwitchFailure[]
  fromProviderCode?: string | null
  id: string
  lastError?: string | null
  mode: 'move' | 'replace'
  repositoryId: string
  startedAtUtc?: string | null
  status: 'Completed' | 'CompletedWithErrors' | 'Failed' | 'Queued' | 'Running'
  toProviderCode: string
  totalBytes: number
  totalFiles: number
}

/** Where a folder should switch to: the same values the folder wizard saves for its storage. */
export type StorageSwitchTarget = {
  storageConnectorId?: string | null
  storageProviderCode: string
  storageProviderId?: string | null
}

const tenantHeaders = () => {
  const tenantId = authUserStore.getState().session?.tenantId || ''
  return tenantId ? { 'X-Tenant-Id': tenantId } : undefined
}

type ApiError = {
  message?: string
  response?: { data?: { error?: string; message?: string } }
}

const errorText = (error: unknown, fallback: string) => {
  const e = error as ApiError | null
  return (
    e?.response?.data?.error ||
    e?.response?.data?.message ||
    e?.message ||
    fallback
  )
}


/** How many files would move, their size and a rough time, before the user chooses. */
export const previewStorageSwitch = async (
  repositoryId: string,
  target: StorageSwitchTarget,
) => {
  try {
    const { data } = await axiosV6.post(
      `/repositories/${repositoryId}/storage/switch-preview`,
      target,
      { headers: tenantHeaders() },
    )
    return { data: data as StorageSwitchPreview, error: '' }
  } catch (e) {
    return {
      data: null,
      error: errorText(e, 'Could not check the files of this folder.'),
    }
  }
}

/** Starts the background move ("move") or the switch with deletion of the old files ("replace"). */
export const startStorageSwitch = async (
  repositoryId: string,
  body: StorageSwitchTarget & {
    confirmDeleteCount?: number
    mode: 'move' | 'replace'
  },
) => {
  try {
    const { data } = await axiosV6.post(
      `/repositories/${repositoryId}/storage/switch`,
      body,
      { headers: tenantHeaders() },
    )
    return { data: data as StorageSwitchStatus, error: '' }
  } catch (e) {
    return {
      data: null,
      error: errorText(e, 'Could not start the storage switch.'),
    }
  }
}

/** The folder's latest switch and its progress; null when it never had one. */
export const getStorageSwitch = async (repositoryId: string) => {
  try {
    const { data, status } = await axiosV6.get(
      `/repositories/${repositoryId}/storage/switch`,
      { headers: tenantHeaders() },
    )
    return {
      data: status === 204 || !data ? null : (data as StorageSwitchStatus),
      error: '',
    }
  } catch (e) {
    return { data: null, error: errorText(e, 'Could not load the progress.') }
  }
}
