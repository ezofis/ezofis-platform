import { create } from 'zustand'
/** Role, department, size and industry are asked on the Complete setup page, so the wizard starts after them. */
export const FIRST_STEP = 5
type Answer = string | string[]
type Store = {
  answers: Record<string, Answer>
  /** "Activate workspace" is running (the "workspace is active" screen shows): leaving now would cut the setup short. */
  isLaunching: boolean
  /** Sign-in resumed a saved sign-up past Personalize: open this step instead of starting at Personalize. */
  resumeStep: null | number
  step: number
  /** Terms ticked on the Complete setup page, kept for when Back returns to it. */
  termsAccepted: boolean
  totalSteps: number
  back: () => void
  next: () => void
  reset: () => void
  restart: () => void
  setAnswer: (question: string, answer: Answer) => void
  setIsLaunching: (isLaunching: boolean) => void
  setResume: (step: null | number, answers?: Record<string, Answer>) => void
  setStep: (step: number) => void
  setTermsAccepted: (accepted: boolean) => void
}

const onBoardingStore = create<Store>()((set) => ({
  answers: {},
  isLaunching: false,
  resumeStep: null,
  step: FIRST_STEP,
  termsAccepted: false,
  // Personalize (5) → set-up (6); the account step is the Complete setup page before these.
  totalSteps: 6,

  // Going back drops a resumed step: the page then starts at Personalize like a normal sign-up.
  back: () =>
    set((state) => ({
      resumeStep: null,
      step: Math.max(state.step - 1, FIRST_STEP),
    })),

  next: () =>
    set((state) => ({
      step: Math.min(state.step + 1, state.totalSteps),
    })),

  reset: () =>
    set(() => ({
      answers: {},
      resumeStep: null,
      step: FIRST_STEP,
      termsAccepted: false,
    })),

  /**
   * Back to the first wizard step (or the resumed one), keeping the answers given so far. The resumed step is kept
   * (not cleared here): the page runs this twice in development, and the second run must not drop it.
   */
  restart: () =>
    set((state) => ({
      step: state.resumeStep ?? FIRST_STEP,
    })),

  setAnswer: (question: string, answer: Answer) =>
    set((state) => ({
      answers: {
        ...state.answers,
        [question]: answer,
      },
    })),

  setIsLaunching: (isLaunching) => set(() => ({ isLaunching })),

  setResume: (step, answers) =>
    set((state) => ({
      answers: answers ?? state.answers,
      resumeStep: step,
    })),

  setStep: (step: number) => set(() => ({ step })),

  setTermsAccepted: (accepted: boolean) =>
    set(() => ({ termsAccepted: accepted })),
}))

export default onBoardingStore
