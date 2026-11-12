import { create } from 'zustand'

/**
 * Manual: the chat asks before each step of an upload, workflow start, report or dashboard.
 * Auto: the chat runs those steps itself and only stops when something required is missing.
 */
export type ChatRunMode = 'auto' | 'manual'

const STORAGE_KEY = 'askAiRunMode'

type ChatModeState = {
  mode: ChatRunMode
  setMode: (mode: ChatRunMode) => void
}

function readMode(): ChatRunMode {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === 'auto'
      ? 'auto'
      : 'manual'
  } catch {
    return 'manual'
  }
}

const useChatModeStore = create<ChatModeState>()((set) => ({
  mode: readMode(),
  setMode: (mode) => {
    try {
      window.localStorage.setItem(STORAGE_KEY, mode)
    } catch {
      // Remembering the choice is only a convenience.
    }
    set({ mode })
  },
}))

export default useChatModeStore
