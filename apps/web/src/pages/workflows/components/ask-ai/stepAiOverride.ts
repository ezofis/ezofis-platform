import { create } from 'zustand'

/**
 * Lets a step's settings take over the panel's "Ask AI to change this step"
 * box, e.g. the Prompt agent, where the request rewrites the step's prompt.
 * Keyed by step id; the box falls back to the workflow assistant otherwise.
 */
interface StepAiOverride {
  handlers: Record<string, (request: string) => Promise<void>>
  set: (stepId: string, handler?: (request: string) => Promise<void>) => void
}

const useStepAiOverride = create<StepAiOverride>((set) => ({
  handlers: {},
  set: (stepId, handler) =>
    set((state) => {
      const handlers = { ...state.handlers }
      if (handler) handlers[stepId] = handler
      else delete handlers[stepId]
      return { handlers }
    }),
}))

export default useStepAiOverride
