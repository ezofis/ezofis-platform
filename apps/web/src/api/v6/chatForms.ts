// Filling a request form by chat (contracts/agent-builder/chat-api.md).
import { axiosV6 } from '@/api/axios'

const BASE = '/chat-forms' // axiosV6 already adds /api

export interface ChatCheck {
  id: string
  message: string
  name: string
  outcome: 'errored' | 'failed' | 'passed' | 'skipped'
}

export interface ChatFile {
  blobPath: string
  name: string
}

export interface ChatMatch {
  field: string
  options: { label: string; values?: Record<string, unknown> }[]
  row?: number
}

export interface ChatMessage {
  edited?: string[]
  files?: ChatFile[]
  message?: string
  values?: Record<string, unknown>
}

export interface ChatMissing {
  field: string
  label: string
  options?: string[]
  row?: number
  type?: string
}

export interface ChatTurn {
  /** The one field the agent is asking for now. */
  ask?: string | null
  checks: ChatCheck[]
  conversation: string
  follow_ups_left: number
  matches: ChatMatch[]
  missing: ChatMissing[]
  notes: { source?: string; text: string }[]
  reply: string
  status: 'done' | 'failed' | 'running'
  values: Record<string, unknown>
}

export const chatFormsApi = {
  async read(conversation: string): Promise<ChatTurn> {
    const { data } = await axiosV6.get(
      `${BASE}/conversations/${encodeURIComponent(conversation)}`,
      { skipCancellation: true },
    )
    return data.chat
  },

  async start(workflowId: string, body: ChatMessage): Promise<ChatTurn> {
    const { data } = await axiosV6.post(
      `${BASE}/${encodeURIComponent(workflowId)}/conversations`,
      body,
    )
    return data.chat
  },

  async turn(conversation: string, body: ChatMessage): Promise<ChatTurn> {
    const { data } = await axiosV6.post(
      `${BASE}/conversations/${encodeURIComponent(conversation)}/turns`,
      body,
    )
    return data.chat
  },

  async uploadFiles(files: File[]): Promise<ChatFile[]> {
    const form = new FormData()
    files.forEach((file) => form.append('files', file))
    const { data } = await axiosV6.post(`${BASE}/files`, form, {
      headers: { 'Content-Type': 'multipart/form-data' },
    })
    return data.files
  },
}
