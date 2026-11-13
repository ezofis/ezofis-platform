import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  FOLDER_SETUP_VIDEOS,
  GROUP_SETUP_VIDEOS,
  helpVideo,
  PORTAL_SETUP_VIDEOS,
  resolveHelpVideoUrl,
  USER_SETUP_VIDEOS,
} from './helpVideos'
import {
  FOLDER_SETUP_GUIDES,
  GROUP_SETUP_GUIDES,
  PORTAL_SETUP_GUIDES,
  USER_SETUP_GUIDES,
} from './pageGuides'

const get = vi.hoisted(() => vi.fn())
vi.mock('@/api/axios', () => ({ axiosV6: { get } }))

const fileOf = (url: string) =>
  url
    .replace(/^help-video:/, '')
    .split('?')[0]
    .split('/')
    .pop()

describe('help videos', () => {
  beforeEach(async () => {
    get.mockReset()
    const { clearHelpVideoLinkCache } = await import('@/api/v6/helpVideos')
    clearHelpVideoLinkCache()
  })

  it('gives every wizard step its own private video file', () => {
    expect(Object.values(FOLDER_SETUP_VIDEOS)).toEqual([
      'help-video:01_Folder_Details.mp4',
      'help-video:02_Fields.mp4',
      'help-video:03_Storage.mp4',
      'help-video:04_Versioning.mp4',
      'help-video:05_PII_Redaction.mp4',
      'help-video:06_Integrations.mp4',
    ])
    expect(fileOf(GROUP_SETUP_VIDEOS.details)).toBe('01_Group_Details.mp4')
    expect(fileOf(GROUP_SETUP_VIDEOS.members)).toBe('02_Members.mp4')
    expect(fileOf(GROUP_SETUP_VIDEOS.review)).toBe('03_Review.mp4')
    expect(fileOf(PORTAL_SETUP_VIDEOS.details)).toBe('01_Portal_Details.mp4')
    expect(fileOf(PORTAL_SETUP_VIDEOS.authentication)).toBe(
      '02_Authentication.mp4',
    )
    expect(fileOf(PORTAL_SETUP_VIDEOS.workflows)).toBe('03_Workflows.mp4')
    expect(fileOf(PORTAL_SETUP_VIDEOS.review)).toBe('04_Review.mp4')
    expect(fileOf(USER_SETUP_VIDEOS.login)).toBe('01_Login_Details.mp4')
    expect(fileOf(USER_SETUP_VIDEOS.business)).toBe('02_Business_Detail.mp4')
    expect(fileOf(USER_SETUP_VIDEOS.groups)).toBe('03_Group_Assignment.mp4')
    expect(fileOf(USER_SETUP_VIDEOS.authentication)).toBe(
      '04_Authentication.mp4',
    )
    expect(fileOf(USER_SETUP_VIDEOS.review)).toBe('05_Review.mp4')
  })

  it('uses the same step keys as the page guides', () => {
    expect(Object.keys(FOLDER_SETUP_VIDEOS).sort()).toEqual(
      Object.keys(FOLDER_SETUP_GUIDES).sort(),
    )
    expect(Object.keys(GROUP_SETUP_VIDEOS).sort()).toEqual(
      Object.keys(GROUP_SETUP_GUIDES).sort(),
    )
    expect(Object.keys(PORTAL_SETUP_VIDEOS).sort()).toEqual(
      Object.keys(PORTAL_SETUP_GUIDES).sort(),
    )
    expect(Object.keys(USER_SETUP_VIDEOS).sort()).toEqual(
      Object.keys(USER_SETUP_GUIDES).sort(),
    )
  })

  it('asks the API for a signed link once, then reuses it', async () => {
    const signed = 'https://storage.example.com/help-videos/02_Fields.mp4?sig=x'
    get.mockResolvedValue({
      data: {
        expiresAtUtc: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
        url: signed,
      },
    })

    await expect(resolveHelpVideoUrl('help-video:02_Fields.mp4')).resolves.toBe(
      signed,
    )
    await expect(resolveHelpVideoUrl('help-video:02_Fields.mp4')).resolves.toBe(
      signed,
    )
    expect(get).toHaveBeenCalledTimes(1)
    expect(get.mock.calls[0][0]).toBe('/help-videos/02_Fields.mp4/link')
  })

  it('leaves ordinary video URLs alone', async () => {
    const url = 'https://www.youtube.com/watch?v=abcdefg'
    await expect(resolveHelpVideoUrl(url)).resolves.toBe(url)
    expect(get).not.toHaveBeenCalled()
  })

  it('links straight to a public copy when one is configured', () => {
    expect(
      helpVideo('02_Fields.mp4', 'https://cdn.example.com/videos/?sv=1&sig=x'),
    ).toBe('https://cdn.example.com/videos/02_Fields.mp4?sv=1&sig=x')
  })
})
