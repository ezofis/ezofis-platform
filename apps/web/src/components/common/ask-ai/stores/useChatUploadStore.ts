import { create } from 'zustand'

/** Keep the attached file this long, so a later message can upload it. */
const KEEP_MS = 30 * 60 * 1000

/** A step the chat asks the open upload screen to do. */
export type ChatUploadCommand = {
  id: number
  /** proceed: Intelligent Upload goes to indexing (optionally in repositoryId). */
  repositoryId?: string
  /** set_fields in Auto mode: the step to run once the values are in (submit or index). */
  then?: 'index' | 'submit'
  type: 'cancel' | 'index' | 'proceed' | 'set_fields' | 'submit'
  /** set_fields: field key -> value. */
  values?: Record<string, string>
}

type ChatUploadState = {
  /** The chat opened Upload / Intelligent Upload and waits for it to finish. */
  active: boolean
  command: ChatUploadCommand | null
  files: File[]
  /** Workflow whose New request screen the chat asked to open. */
  newRequestWorkflowId: string
  savedAt: number
  /** When the chat last started a screen; a screen that is already open uses it to pick
   *  up the new file (it would otherwise only read it when it first opens). */
  startedAt: number

  clearCommand: () => void
  sendCommand: (command: Omit<ChatUploadCommand, 'id'>) => void
  setActive: (active: boolean) => void
  setFiles: (files: File[]) => void
  setNewRequestWorkflowId: (workflowId: string) => void
  /** The kept files (once), or [] when none or too old. */
  takeFiles: () => File[]
}

/** The file attached in Ask AI, handed to the Folders upload screens. */
const useChatUploadStore = create<ChatUploadState>()((set, get) => ({
  active: false,
  command: null,
  files: [],
  newRequestWorkflowId: '',
  savedAt: 0,
  startedAt: 0,

  clearCommand: () => set({ command: null }),
  sendCommand: (command) => set({ command: { ...command, id: Date.now() } }),
  takeFiles: () => {
    const { files, savedAt } = get()
    set({ files: [], savedAt: 0 })
    return Date.now() - savedAt <= KEEP_MS ? files : []
  },
  setActive: (active) =>
    set(active ? { active, startedAt: Date.now() } : { active, command: null }),
  setFiles: (files) => set({ files, savedAt: Date.now() }),
  setNewRequestWorkflowId: (newRequestWorkflowId) =>
    set({ newRequestWorkflowId }),
}))

export default useChatUploadStore
