import { useQuery } from '@tanstack/react-query'
import { PROFILE_QUESTION } from '@/constants/profileQuestions'
import authUserStore from '@/stores/authUserStore'
import { axiosV6 } from '../axios'

export type ProfileAnswers = {
  companySize?: string
  department?: string
  industry?: string
  role?: string
}

type SavedAnswer = { answer?: unknown; question?: string }

const asText = (value: unknown) => {
  const text = Array.isArray(value) ? value[0] : value
  if (typeof text !== 'string') return undefined
  const trimmed = text.trim()
  // "Other" without typed text says nothing about the user.
  return trimmed && trimmed !== 'Other' ? trimmed : undefined
}

/** Picks role, department, size and industry out of the saved sign-up answers. */
export const toProfileAnswers = (questions: SavedAnswer[]): ProfileAnswers => {
  const byQuestion = new Map(
    questions.map((q) => [
      String(q.question ?? '')
        .trim()
        .toLowerCase(),
      q.answer,
    ]),
  )
  const read = (key: string) => asText(byQuestion.get(key.toLowerCase()))
  return {
    companySize: read(PROFILE_QUESTION.companySize),
    department: read(PROFILE_QUESTION.department),
    industry: read(PROFILE_QUESTION.industry),
    role: read(PROFILE_QUESTION.role),
  }
}

/**
 * The signed-in user's sign-up answers in this workspace. Empty when they skipped them, were invited
 * instead of signing up, or the call fails: callers then fall back to general suggestions.
 */
export const getMyProfileAnswers = async (
  userId = authUserStore.getState().session?.id,
): Promise<ProfileAnswers> => {
  if (!userId) return {}
  try {
    const { data } = await axiosV6({
      method: 'GET',
      skipCancellation: true,
      url: `/Users/${userId}/pre-questions`,
    })
    const questions = (data?.questions ??
      data?.Questions ??
      []) as SavedAnswer[]
    return Array.isArray(questions) ? toProfileAnswers(questions) : {}
  } catch {
    return {}
  }
}

/**
 * The signed-in user's sign-up answers; null until they are loaded. Waits for the user session: after switching to
 * the Sandbox the page reloads without one, and the folder setup can open before /userSession has answered.
 */
export const useMyProfileAnswers = (): null | ProfileAnswers => {
  const userId = authUserStore((state) => state.session?.id)
  const { data } = useQuery({
    enabled: Boolean(userId),
    queryKey: ['profileAnswers', userId],
    staleTime: 5 * 60 * 1000,
    queryFn: () => getMyProfileAnswers(userId),
  })
  return data ?? null
}
