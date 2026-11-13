import { axiosV6 } from '../axios'

/**
 * Settings-wizard help videos live in a private storage container. The API
 * signs a short-lived, read-only link to one video:
 * GET /help-videos/{fileName}/link -> { url, expiresAtUtc }.
 */

const BASE_URL = '/help-videos'
// Ask again a little before the link runs out, so playback never starts on an expired link.
const REFRESH_BEFORE_MS = 2 * 60 * 1000

type HelpVideoLink = { expiresAtUtc: string; url: string }

const cache = new Map<string, { expiresAt: number; url: string }>()

export async function getHelpVideoLink(fileName: string): Promise<string> {
  const cached = cache.get(fileName)
  if (cached && cached.expiresAt - REFRESH_BEFORE_MS > Date.now()) {
    return cached.url
  }

  const { data } = await axiosV6.get<HelpVideoLink>(
    `${BASE_URL}/${encodeURIComponent(fileName)}/link`,
    { skipCancellation: true } as never,
  )
  if (!data?.url) throw new Error('No help video link returned')

  const expiresAt = Date.parse(data.expiresAtUtc) || Date.now() + 10 * 60 * 1000
  cache.set(fileName, { expiresAt, url: data.url })
  return data.url
}

/** Test helper: forget the signed links. */
export const clearHelpVideoLinkCache = () => cache.clear()
