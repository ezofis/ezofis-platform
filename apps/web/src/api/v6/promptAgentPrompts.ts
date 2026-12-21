import authUserStore from '@/stores/authUserStore'
import { axiosV6 } from '../axios'
import { getV6ApiErrorMessage } from './auth'

export interface PromptAgentPrompt {
  model: string | null
  prompt: string
  step: string
}

/** The two prompts a Prompt agent step can use. */
export type PromptAgentStep = 'classification' | 'ocr_to_json'

const tenantHeaders = () => {
  const tenantId = authUserStore.getState().session?.tenantId || ''
  return tenantId ? { 'X-Tenant-Id': tenantId } : undefined
}

const errorOf = (error: unknown, fallback: string) =>
  new Error(
    getV6ApiErrorMessage(
      (error as { response?: { data?: unknown } })?.response?.data,
      fallback,
    ),
  )

/** GET /api/workflows/{id}/prompt-agent/prompts/{step}: the saved prompt, empty when none is saved yet. */
export const getPromptAgentPrompt = async (
  workflowId: string,
  step: PromptAgentStep,
): Promise<PromptAgentPrompt> => {
  try {
    const { data } = await axiosV6.get<PromptAgentPrompt>(
      `/workflows/${workflowId}/prompt-agent/prompts/${step}`,
      { headers: tenantHeaders() },
    )
    return data
  } catch (error) {
    throw errorOf(error, 'Could not load the prompt.')
  }
}

/** PUT /api/workflows/{id}/prompt-agent/prompts/{step}: saves the prompt for this workflow and step. */
export const savePromptAgentPrompt = async (
  workflowId: string,
  step: PromptAgentStep,
  prompt: string,
): Promise<PromptAgentPrompt> => {
  try {
    const { data } = await axiosV6.put<PromptAgentPrompt>(
      `/workflows/${workflowId}/prompt-agent/prompts/${step}`,
      { prompt },
      { headers: tenantHeaders() },
    )
    return data
  } catch (error) {
    throw errorOf(error, 'Could not save the prompt.')
  }
}
