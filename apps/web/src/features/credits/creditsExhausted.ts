import { create } from 'zustand'

/** Code the API sends with 402 when the workspace has 0 credits left (hard block). */
export const CREDITS_EXHAUSTED_CODE = 'credits_exhausted'

type CreditsExhaustedState = {
  message: string | null
  close: () => void
  open: (message?: string) => void
}

const useCreditsExhaustedStore = create<CreditsExhaustedState>((set) => ({
  message: null,
  close: () => set({ message: null }),
  open: (message) => set({ message: message || '' }),
}))

/** True for an API error body `{ code: 'credits_exhausted' }` with status 402. */
export const isCreditsExhausted = (status?: number, data?: unknown) =>
  status === 402 &&
  typeof data === 'object' &&
  data !== null &&
  (data as { code?: unknown }).code === CREDITS_EXHAUSTED_CODE

/** Called by the axios interceptors: shows the one app-wide "credits used up" dialog. */
export const showCreditsExhausted = (data?: unknown) => {
  const error = (data as { error?: unknown } | undefined)?.error
  useCreditsExhaustedStore
    .getState()
    .open(typeof error === 'string' ? error : undefined)
}

export default useCreditsExhaustedStore
