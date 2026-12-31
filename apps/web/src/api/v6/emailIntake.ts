import type { AxiosRequestConfig } from 'axios'
import authUserStore from '@/stores/authUserStore'
import { axiosV6 } from '../axios'
import { getV6ApiErrorMessage } from './auth'

/**
 * Email Intake for the Mail Connect page: after the user signs in with Gmail, the mailbox is
 * linked to a workflow and every new email goes in whole as .eml.
 * POST /email-ingest/intake/mailboxes, GET /email-ingest/intake/mailboxes?workflowId=,
 * DELETE /email-ingest/mailboxes/{id}.
 */

export interface EmailIntakeConnectResult {
  mailbox: EmailIntakeMailbox
  pushEnabled: boolean
  pushError: null | string
  pushExpirationUtc: null | string
}

export interface EmailIntakeMailbox {
  connectorId: string
  connectorProviderCode: null | string
  externalAccountEmail: null | string
  id: string
  isEnabled: boolean
  lastError: null | string
  lastPolledAtUtc: null | string
  workflowId: string
}

const BASE_URL = '/email-ingest'

const tenantId = () => {
  const store = authUserStore.getState()
  return (
    store.session?.tenantId ||
    (store.identity as null | { tenantId?: string })?.tenantId ||
    ''
  )
}

const request = async <T>(
  config: AxiosRequestConfig,
  fallback: string,
): Promise<T> => {
  const tid = tenantId()
  try {
    const { data } = await axiosV6({
      ...config,
      headers: tid ? { 'X-Tenant-Id': tid } : undefined,
      skipCancellation: true,
    })
    return data as T
  } catch (error) {
    const data = (error as { response?: { data?: unknown } })?.response?.data
    throw new Error(getV6ApiErrorMessage(data, fallback))
  }
}

/** Links the signed-in mailbox to the workflow and turns on new-mail alerts. */
export const connectEmailIntakeMailbox = (
  connectorId: string,
  workflowId: string,
) =>
  request<EmailIntakeConnectResult>(
    {
      data: { connectorId, workflowId },
      method: 'POST',
      url: `${BASE_URL}/intake/mailboxes`,
    },
    'Could not connect the mailbox.',
  )

/** Signs in to an IMAP mailbox and saves it as a connection; link it with `connectEmailIntakeMailbox`. */
export const connectEmailIntakeImap = (data: {
  email: string
  /** A user's own mailbox, seen and used by them only. */
  forSelf?: boolean
  host: string
  password: string
  port: number
  username?: string
}) =>
  request<{ connectorId: string; email: string }>(
    { data, method: 'POST', url: `${BASE_URL}/intake/imap` },
    'Could not connect the mailbox.',
  )

/** The mailboxes the signed-in user connected for themselves on a workflow. */
export const listMyMailboxes = (workflowId: string) =>
  request<EmailIntakeMailbox[]>(
    {
      method: 'GET',
      params: { workflowId },
      url: `${BASE_URL}/intake/mailboxes/mine`,
    },
    'Could not load your mailboxes.',
  )

/**
 * Signs EZOFIS out of a connected mail account (Integrations connection). Every workflow that reads it stops, until
 * someone signs in to it again.
 */
export const disconnectMailAccount = (connectorId: string) =>
  request<unknown>(
    { method: 'POST', url: `/connector/${connectorId}/disconnect` },
    'Could not disconnect the mailbox.',
  )

export const listEmailIntakeMailboxes = (workflowId?: string) =>
  request<EmailIntakeMailbox[]>(
    {
      method: 'GET',
      params: workflowId ? { workflowId } : undefined,
      url: `${BASE_URL}/intake/mailboxes`,
    },
    'Could not load the connected mailboxes.',
  )

/** The full status file of one email (as written by the API). */
export interface EmailActivityDetail {
  email: {
    attachments?: {
      contentType?: string
      fileName?: string
      inline?: boolean
      sizeBytes?: number
    }[]
    from?: string
    subject?: string
  }
  receivedAtUtc: string
  status: string
  decision?: string
  error?: string
  history?: { atUtc: string; message: string }[]
  mailbox?: string
  rule?: {
    attachEmail?: boolean
    fileTypes?: string[]
    noMatchingFile?: string
    ticketFor?: string
  }
  source?: string
  summary?: string
  tickets?: {
    error?: string
    file?: string
    key: string
    status: string
    ticketId?: string
  }[]
}

/** One row of the admin Email activity report (from the status file next to each email). */
export interface EmailActivityItem {
  attachments: number
  decision: null | string
  error: null | string
  folder: string
  from: null | string
  mailbox: null | string
  receivedAtUtc: string
  source: null | string
  status: string
  subject: null | string
  ticketsCreated: number
  ticketsTotal: number
  workflowId: string
  /** Requests this email started, with their request numbers (null when not found). */
  requests?: null | { instanceId: string; requestNo: null | string }[]
}

/**
 * Admin only: emails received between two moments (at most 31 days apart), for one workflow or, without
 * workflowId, for every workflow.
 */
export const listEmailActivity = (
  fromUtc: string,
  toUtc: string,
  workflowId?: null | string,
) =>
  request<EmailActivityItem[]>(
    {
      method: 'GET',
      params: workflowId ? { fromUtc, toUtc, workflowId } : { fromUtc, toUtc },
      url: `${BASE_URL}/activity`,
    },
    'Could not load the email activity.',
  )

/** The workflow id inside an email's folder (email-intake/{id without dashes}/…), for its detail and .eml calls. */
export const workflowIdOfFolder = (folder: string) => folder.split('/')[1] ?? ''

export const getEmailActivityDetail = (workflowId: string, folder: string) =>
  request<EmailActivityDetail>(
    {
      method: 'GET',
      params: { folder },
      url: `${BASE_URL}/workflows/${workflowId}/activity/detail`,
    },
    'Could not load this email.',
  )

/** Downloads the original .eml of one email. */
export const downloadEmailActivityEml = async (
  workflowId: string,
  folder: string,
  fileName: string,
) => {
  const blob = await request<Blob>(
    {
      method: 'GET',
      params: { folder },
      responseType: 'blob',
      url: `${BASE_URL}/workflows/${workflowId}/activity/eml`,
    },
    'Could not download the email.',
  )
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = fileName
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** Reprocess button: starts the tickets of a failed email again from its saved .eml. */
export const reprocessEmailActivity = (workflowId: string, folder: string) =>
  request<{ queued: number }>(
    {
      method: 'POST',
      params: { folder },
      url: `${BASE_URL}/workflows/${workflowId}/activity/reprocess`,
    },
    'Could not reprocess this email.',
  )

export const disconnectEmailIntakeMailbox = (mailboxId: string) =>
  request<void>(
    { method: 'DELETE', url: `${BASE_URL}/mailboxes/${mailboxId}` },
    'Could not disconnect the mailbox.',
  )

interface MailMessageList {
  items?: { from?: null | string }[]
}

/**
 * Sender addresses of the mailbox's most recent mails (GET /connector/{id}/mail/messages), for the email step's
 * suggestions. Returns plain addresses, newest first, without duplicates.
 */
export const listMailboxRecentSenders = async (
  connectorId: string,
  maxResults = 50,
): Promise<string[]> => {
  const list = await request<MailMessageList>(
    {
      method: 'GET',
      params: { maxResults },
      url: `/connector/${connectorId}/mail/messages`,
    },
    'Could not read the mailbox.',
  )
  const seen = new Set<string>()
  for (const item of list.items ?? []) {
    const raw = String(item.from || '')
    const address = (raw.match(/<([^>]+)>/)?.[1] ?? raw).trim().toLowerCase()
    if (address.includes('@')) seen.add(address)
  }
  return [...seen]
}

/** A custom email category after tuning: the question, threshold and exclusions the email filter uses. */
export interface TunedEmailCategory {
  excludes: { question: string; threshold: number }[]
  question: string
  threshold: number
  report?: { caught?: number; false_alarms_after?: number; missed?: number }
}

/** Prepares a custom email category (POST /email-ingest/categories/tune, about half a minute). Nothing is saved. */
export const tuneEmailCategory = (label: string, description: string) =>
  request<TunedEmailCategory>(
    {
      data: { description, label },
      method: 'POST',
      timeout: 200 * 1000,
      url: `${BASE_URL}/categories/tune`,
    },
    'Could not prepare the category.',
  )
