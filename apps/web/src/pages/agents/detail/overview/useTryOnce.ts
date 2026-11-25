import { useMutation } from '@tanstack/react-query'
import { axiosV6 } from '@/api/axios'
import authUserStore from '@/stores/authUserStore'

/*
 * Thin local client for the Overview "See how it works" panel: one try turn,
 * then the try session is ended. Shapes follow contracts/agent-builder/
 * evaluation-api.md ("Try it").
 * TODO: switch to api/v6/agentTry.ts once slice W2a (Try it tab) merges.
 */

export interface TryOnceAnswer {
  /** Present for tenant admins and staff only; the server removes it for others. */
  admin: { ms?: number; tokensIn?: number; tokensOut?: number } | null
  checks: Array<{ ok: boolean; severity: string; text: string }>
  /** The sentence the server wrote for what ran ("Running the published version (3), live."). */
  label: string
  status: 'done' | 'failed' | 'needs_review'
  summary: string
  target: TryTarget
}

export type TryTarget = 'draft' | 'published'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Raw = Record<string, any>

/** A refusal the panel can explain in plain words. */
export class TryOnceError extends Error {
  code: string
  detail: string
  constructor(code: string, detail: string) {
    super(code)
    this.name = 'TryOnceError'
    this.code = code
    this.detail = detail
  }
}

const tenantHeaders = () => {
  const store = authUserStore.getState()
  const tenantId =
    store.session?.tenantId ||
    (store.identity as { tenantId?: string } | null)?.tenantId ||
    ''
  return { 'X-Tenant-Id': tenantId }
}

const tryUrl = (slug: string) =>
  `/agent-builder/agents/${encodeURIComponent(slug)}/draft/try`

export const normalizeTryAnswer = (
  raw: Raw,
): TryOnceAnswer & { session: string } => {
  const tr = raw?.try ?? raw ?? {}
  const ran = tr.ran ?? {}
  const admin = tr.admin
  const status = ['done', 'failed', 'needs_review'].includes(tr.status)
    ? tr.status
    : 'failed'
  return {
    admin:
      admin && typeof admin === 'object'
        ? {
            ms: typeof admin.ms === 'number' ? admin.ms : undefined,
            tokensIn:
              typeof admin.tokens_in === 'number' ? admin.tokens_in : undefined,
            tokensOut:
              typeof admin.tokens_out === 'number'
                ? admin.tokens_out
                : undefined,
          }
        : null,
    checks: (Array.isArray(tr.checks) ? tr.checks : []).map((c: Raw) => ({
      ok: Boolean(c?.ok),
      severity: String(c?.severity ?? 'error'),
      text: String(c?.text ?? ''),
    })),
    label: String(ran.label ?? ''),
    session: String(tr.session ?? ''),
    status,
    summary: String(tr.summary ?? ''),
    target: ran.target === 'published' ? 'published' : 'draft',
  }
}

const toTryError = (error: unknown): never => {
  const data = (error as { response?: { data?: Raw } })?.response?.data
  if (data && typeof data.error === 'string')
    throw new TryOnceError(data.error, String(data.detail ?? ''))
  throw error
}

/** One turn, then the session is ended (the panel has no follow-ups). */
export const tryOnce = async (
  slug: string,
  message: string,
  target: TryTarget,
): Promise<TryOnceAnswer> => {
  let answer: ReturnType<typeof normalizeTryAnswer>
  try {
    const { data } = await axiosV6({
      data: { message, target },
      headers: tenantHeaders(),
      method: 'POST',
      url: tryUrl(slug),
    })
    answer = normalizeTryAnswer(data)
  } catch (error) {
    return toTryError(error)
  }
  if (answer.session)
    void axiosV6({
      headers: tenantHeaders(),
      method: 'DELETE',
      url: `${tryUrl(slug)}/${encodeURIComponent(answer.session)}`,
    }).catch(() => undefined)
  const { session: _session, ...rest } = answer
  return rest
}

/**
 * Runs the published version when the agent has one, else the draft. When the
 * server says there is no published version after all, it asks for the draft.
 */
export default function useTryOnce(slug: string, hasPublished: boolean) {
  return useMutation({
    mutationFn: async (message: string) => {
      const target: TryTarget = hasPublished ? 'published' : 'draft'
      try {
        return await tryOnce(slug, message, target)
      } catch (error) {
        if (
          target === 'published' &&
          error instanceof TryOnceError &&
          error.code === 'no_published_version'
        )
          return tryOnce(slug, message, 'draft')
        throw error
      }
    },
  })
}
