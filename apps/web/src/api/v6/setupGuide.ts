import { axiosV6 } from '../axios'
import { getV6ApiErrorMessage } from './auth'

/**
 * Saves setup guide steps the signed-in user has finished. Saved steps are kept on the server;
 * the reply has every finished step, which /userSession also returns as `setupGuideSteps`.
 */
export const saveSetupGuideSteps = async (
  steps: string[],
): Promise<{ data: null | string[]; error: string }> => {
  try {
    const { data } = await axiosV6.post<{ steps?: string[] }>(
      '/users/setup-guide/steps',
      { steps },
      { skipCancellation: true },
    )
    return { data: Array.isArray(data?.steps) ? data.steps : [], error: '' }
  } catch (error: unknown) {
    return {
      data: null,
      error: getV6ApiErrorMessage(
        (error as { response?: { data?: unknown } })?.response?.data,
        'Could not save the setup guide progress',
      ),
    }
  }
}
