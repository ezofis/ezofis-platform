// Step-by-step help videos for the settings wizards (the play button on the
// info card above each step). Keyed like the page guides in ./pageGuides.ts.
// A step without its own video plays the common info video (see InfoCard).
//
// The files live in a PRIVATE "help-videos" storage container (the same
// account holds tenant documents, so it is never opened to the public). Each
// step names its file as `help-video:<file>`; when the user presses play, the
// API signs a short-lived, read-only link to that one file
// (resolveHelpVideoUrl, GET /help-videos/{file}/link).
//
// VITE_HELP_VIDEO_BASE_URL can instead point at a public copy (for example a
// CDN); the steps then link to it directly.

import { getHelpVideoLink } from '@/api/v6/helpVideos'

export const HELP_VIDEO_PREFIX = 'help-video:'

const publicBase = String(import.meta.env.VITE_HELP_VIDEO_BASE_URL || '').trim()

/** Direct URL of one file under a public base (a SAS query is kept after the file name). */
export const helpVideoPublicUrl = (fileName: string, base: string) => {
  const [path, query] = base.split('?')
  const url = `${path.replace(/\/+$/, '')}/${encodeURIComponent(fileName)}`
  return query ? `${url}?${query}` : url
}

/** What a wizard step stores for one help video file, e.g. helpVideo('02_Fields.mp4'). */
export const helpVideo = (fileName: string, base = publicBase) =>
  base ? helpVideoPublicUrl(fileName, base) : `${HELP_VIDEO_PREFIX}${fileName}`

export const isPrivateHelpVideo = (url?: string | null): url is string =>
  Boolean(url?.startsWith(HELP_VIDEO_PREFIX))

/**
 * Turns a step's video into something the player can load: private help
 * videos get a signed link from the API, other URLs are returned as they are.
 */
export const resolveHelpVideoUrl = async (url: string) =>
  isPrivateHelpVideo(url)
    ? getHelpVideoLink(url.slice(HELP_VIDEO_PREFIX.length))
    : url

/** Folder setup wizard, by step id (1-6). */
export const FOLDER_SETUP_VIDEOS: Record<number, string> = {
  1: helpVideo('01_Folder_Details.mp4'),
  2: helpVideo('02_Fields.mp4'),
  3: helpVideo('03_Storage.mp4'),
  4: helpVideo('04_Versioning.mp4'),
  5: helpVideo('05_PII_Redaction.mp4'),
  6: helpVideo('06_Integrations.mp4'),
}

/** Group setup wizard, by step key. */
export const GROUP_SETUP_VIDEOS: Record<string, string> = {
  details: helpVideo('01_Group_Details.mp4'),
  members: helpVideo('02_Members.mp4'),
  review: helpVideo('03_Review.mp4'),
}

/** Portal setup wizard, by step key. */
export const PORTAL_SETUP_VIDEOS: Record<string, string> = {
  authentication: helpVideo('02_Authentication.mp4'),
  details: helpVideo('01_Portal_Details.mp4'),
  review: helpVideo('04_Review.mp4'),
  workflows: helpVideo('03_Workflows.mp4'),
}

/** User setup wizard (User Management), by step key. */
export const USER_SETUP_VIDEOS: Record<string, string> = {
  authentication: helpVideo('04_Authentication.mp4'),
  business: helpVideo('02_Business_Detail.mp4'),
  groups: helpVideo('03_Group_Assignment.mp4'),
  login: helpVideo('01_Login_Details.mp4'),
  review: helpVideo('05_Review.mp4'),
}
