import { create } from 'zustand'
/** Role, department, size and industry are asked on the Complete setup page, so the wizard starts after them. */
export const FIRST_STEP = 5
type Answer = string | string[]
type Store = {
  answers: Record<string, Answer>
  step: number
  /** Terms ticked on the Complete setup page, kept for when Back returns to it. */
  termsAccepted: boolean
  totalSteps: number
  back: () => void
  next: () => void
  reset: () => void
  restart: () => void
  setAnswer: (question: string, answer: Answer) => void
  setStep: (step: number) => void
  setTermsAccepted: (accepted: boolean) => void
}

const onBoardingStore = create<Store>()((set) => ({
  answers: {},
  step: FIRST_STEP,
  termsAccepted: false,
  // Personalize (5) → set-up (6); the account step is the Complete setup page before these.
  totalSteps: 6,

  back: () =>
    set((state) => ({
      step: Math.max(state.step - 1, FIRST_STEP),
    })),

  next: () =>
    set((state) => ({
      step: Math.min(state.step + 1, state.totalSteps),
    })),

  reset: () =>
    set(() => ({ answers: {}, step: FIRST_STEP, termsAccepted: false })),

  /** Back to the first wizard step, keeping the answers given on the Complete setup page. */
  restart: () => set(() => ({ step: FIRST_STEP })),

  setAnswer: (question: string, answer: Answer) =>
    set((state) => ({
      answers: {
        ...state.answers,
        [question]: answer,
      },
    })),

  setStep: (step: number) => set(() => ({ step })),

  setTermsAccepted: (accepted: boolean) =>
    set(() => ({ termsAccepted: accepted })),
}))

export default onBoardingStore
