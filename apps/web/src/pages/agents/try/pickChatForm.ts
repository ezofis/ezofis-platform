import type { WhereUsedRow } from '@/api/v6/agentUse'

export interface ChatFormChoice {
  id: string
  name: string
  /** Set when the form was taken from a workflow that already uses the agent. */
  workflowName?: string
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/**
 * The form Try it fills without asking: the one chosen last time, else the form of a workflow that already uses this chat agent
 * (a live one first), else the only published form. Null when the person has to choose.
 */
export default function pickChatForm(
  steps: WhereUsedRow[],
  forms: { id: string; name: string }[],
  remembered: string,
): ChatFormChoice | null {
  const published = (id: string) => forms.find((f) => same(f.id, id))
  const last = remembered ? published(remembered) : undefined
  if (last) return last
  const wired = steps
    .filter((s) => s.stepId === 'chat-form' && s.formId)
    .sort((a, b) => Number(b.workflowLive) - Number(a.workflowLive))[0]
  if (wired?.formId)
    return {
      id: wired.formId,
      name: published(wired.formId)?.name ?? wired.workflowName,
      workflowName: wired.workflowName,
    }
  return forms.length === 1 ? forms[0]! : null
}

const key = (slug: string) => `agent-try-form:${slug}`

/** Browser storage can be turned off; the choice is then only kept while the page is open. */
export const rememberedForm = (slug: string): string => {
  try {
    return window.localStorage.getItem(key(slug)) ?? ''
  } catch {
    return ''
  }
}

export const rememberForm = (slug: string, id: string) => {
  try {
    if (id) window.localStorage.setItem(key(slug), id)
    else window.localStorage.removeItem(key(slug))
  } catch {
    /* not kept */
  }
}
