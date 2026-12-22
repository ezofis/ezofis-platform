import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import type { TemplateModule } from '@/api/v6/templates'
import type { TemplateForm } from './templateForm'

/** The design read from a builder, waiting on the editor page for its Save. */
export type PendingDesign = { json: unknown; sourceId: string }

/** The template being made: the card as typed (not saved yet), and the design that came back from the real builder. */
export type TemplateDraft = {
  /** Ids of the module's items before the builder was opened, so the one built there can be told apart. */
  before?: string[]
  form: TemplateForm
  module: TemplateModule
  pending?: PendingDesign
}

type State = {
  draft: null | TemplateDraft
  clear: () => void
  setPending: (pending: PendingDesign | undefined) => void
  start: (draft: TemplateDraft) => void
}

/** Survives a page reload (the builders are full pages), not a closed tab. */
const useTemplateStudioStore = create<State>()(
  persist(
    (set) => ({
      draft: null,
      clear: () => set({ draft: null }),
      start: (draft) => set({ draft }),
      setPending: (pending) =>
        set((s) => (s.draft ? { draft: { ...s.draft, pending } } : s)),
    }),
    {
      name: 'template-studio',
      storage: createJSONStorage(() => sessionStorage),
    },
  ),
)

/** Where a builder's back arrow and Save template go: the editor page with the card as it was typed. */
export const editorLocation = (draft: TemplateDraft) => ({
  search: {
    edit: draft.form.isNew ? 'new' : draft.form.key,
    module: draft.module,
    section: 'templates',
  },
  to: '/staff',
})

export default useTemplateStudioStore
