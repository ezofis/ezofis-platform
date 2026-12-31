import authUserStore from '@/stores/authUserStore'
import { axiosV6 } from '../axios'
import { getV6ApiErrorMessage } from './auth'

/** A category after preparing: the question, threshold and exclusions the Classification step uses. */
export interface TunedCategory {
  excludes: { question: string; threshold: number }[]
  question: string
  threshold: number
}

/** POST /api/workflows/classification/categories/tune: about half a minute. Nothing is saved. */
export const tuneClassificationCategory = async (
  label: string,
  description: string,
): Promise<TunedCategory> => {
  const tenantId = authUserStore.getState().session?.tenantId || ''
  try {
    const { data } = await axiosV6.post<TunedCategory>(
      '/workflows/classification/categories/tune',
      { description, label },
      {
        headers: tenantId ? { 'X-Tenant-Id': tenantId } : undefined,
        timeout: 200 * 1000,
      },
    )
    return data
  } catch (error) {
    throw new Error(
      getV6ApiErrorMessage(
        (error as { response?: { data?: unknown } })?.response?.data,
        'Could not prepare the category.',
      ),
    )
  }
}
