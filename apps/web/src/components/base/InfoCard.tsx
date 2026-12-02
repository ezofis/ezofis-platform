import type { ReactNode } from 'react'
import { useLingui } from '@lingui/react/macro'
import { useEffect, useId, useRef, useState } from 'react'
import Icon from '@/components/base/icon/Icon'
import Modal from '@/components/base/Modal'
import cn from '@/utils/cn'

export type InfoCardSize = 'sm' | 'md'

type InfoCardProps = {
  className?: string
  description: string
  /** Shown under the description while the card is expanded, e.g. a call to action (clicks do not collapse). */
  footer?: ReactNode
  icon?: string
  showAccent?: boolean
  showVideo?: boolean
  size?: InfoCardSize
  title: string
  /** Shown at the right of the title row instead of the video button (e.g. a progress ring). */
  trailing?: ReactNode
  variant?: InfoCardVariant
  videoUrl?: string
  /**
   * Turns videoUrl into a playable URL when the video is opened (for example
   * a signed link to a private file). A failure plays the common video.
   */
  resolveVideoUrl?: (url: string) => Promise<string>
}

type InfoCardVariant = 'danger' | 'info' | 'success' | 'warning'

const VARIANT_CLASS: Record<
  InfoCardVariant,
  {
    accent: string
    button: string
    divider: string
    icon: string
    iconClass: string
    shell: string
  }
> = {
  danger: {
    accent: 'bg-red-9',
    button:
      'border-red-7 text-red-11 hover:bg-red-2 active:bg-red-3 focus-visible:ring-red-7',
    divider: 'border-red-6',
    icon: 'lucide:alert-circle',
    iconClass: 'text-red-9',
    shell: 'border-red-6 bg-red-2 text-red-12',
  },
  info: {
    accent: 'bg-blue-8',
    button:
      'border-blue-7 text-blue-11 hover:bg-blue-2 active:bg-blue-3 focus-visible:ring-blue-7',
    divider: 'border-blue-5',
    icon: 'lucide:info',
    iconClass: 'text-blue-11',
    shell: 'border-blue-5 bg-blue-2 text-blue-12',
  },
  success: {
    accent: 'bg-green-9',
    button:
      'border-green-7 text-green-11 hover:bg-green-2 active:bg-green-3 focus-visible:ring-green-7',
    divider: 'border-green-6',
    icon: 'lucide:circle-check',
    iconClass: 'text-green-9',
    shell: 'border-green-6 bg-green-2 text-green-12',
  },
  warning: {
    accent: 'bg-orange-9',
    button:
      'border-orange-7 text-orange-11 hover:bg-orange-2 active:bg-orange-3 focus-visible:ring-orange-7',
    divider: 'border-orange-6',
    icon: 'lucide:info',
    iconClass: 'text-orange-9',
    shell: 'border-orange-6 bg-orange-2 text-orange-12',
  },
}

const SIZE_CONFIG: Record<
  InfoCardSize,
  {
    button: string
    buttonIcon: string
    description: string
    header: string
    icon: string
    title: string
    videoButton: string
  }
> = {
  sm: {
    button: 'h-6 gap-1 px-2 text-11 font-medium',
    buttonIcon: 'size-3',
    description: 'px-3 py-2 text-11 leading-relaxed font-normal',
    header: 'gap-2.5 px-3 py-2',
    icon: 'size-4 shrink-0',
    title: 'text-12 font-semibold leading-snug',
    videoButton: 'size-6 [&_svg]:size-3',
  },
  md: {
    button: 'h-6.5 gap-1 px-2.5 text-11 font-semibold',
    buttonIcon: 'size-3.5',
    description: 'px-3.5 py-2.5 text-12 leading-relaxed font-medium',
    header: 'gap-3 px-3.5 py-2.5',
    icon: 'size-4.5 shrink-0',
    title: 'text-13 font-semibold leading-snug',
    videoButton: 'size-7 [&_svg]:size-3.5',
  },
}

const DEFAULT_INFO_VIDEO_URL =
  'https://app.supademo.com/embed/clxbirpmz0rgat2oea5devc2m'

const isEmbedVideo = (url: string) =>
  /youtube\.com|youtu\.be|vimeo\.com|supademo\.com|\/embed\//i.test(url)

const embedSrc = (url: string) => {
  const youtube = url.match(
    /(?:youtube\.com\/(?:watch\?v=|embed\/)|youtu\.be\/)([\w-]{6,})/i,
  )
  if (youtube?.[1]) return `https://www.youtube.com/embed/${youtube[1]}`
  const vimeo = url.match(/vimeo\.com\/(\d+)/i)
  if (vimeo?.[1]) return `https://player.vimeo.com/video/${vimeo[1]}`
  return url
}

export default function InfoCard({
  className,
  description,
  footer,
  icon,
  resolveVideoUrl,
  showAccent = true,
  showVideo = false,
  size = 'md',
  title,
  trailing,
  variant = 'info',
  videoUrl,
}: InfoCardProps) {
  const { t } = useLingui()
  const tone = VARIANT_CLASS[variant]
  const sizes = SIZE_CONFIG[size]
  const [expanded, setExpanded] = useState(true)
  const [videoOpen, setVideoOpen] = useState(false)
  // A step video that fails to load (missing file, storage not public) falls
  // back to the common info video instead of showing a broken player.
  const [failedVideoUrl, setFailedVideoUrl] = useState<string | null>(null)
  const titleId = useId()
  const requestedUrl = videoUrl || (showVideo ? DEFAULT_INFO_VIDEO_URL : '')
  const [resolved, setResolved] = useState<{
    from: string
    url: string
  } | null>(null)
  const failed = Boolean(requestedUrl) && requestedUrl === failedVideoUrl
  const needsResolving =
    Boolean(resolveVideoUrl) && Boolean(requestedUrl) && !failed
  const playbackUrl = failed
    ? DEFAULT_INFO_VIDEO_URL
    : needsResolving
      ? resolved?.from === requestedUrl
        ? resolved.url
        : ''
      : requestedUrl
  const resolvingVideo = needsResolving && !playbackUrl
  // The player shows a placeholder until the first frame is ready, and starts
  // playing by itself once per opening (the user can still pause and play).
  const [readyVideoUrl, setReadyVideoUrl] = useState<string | null>(null)
  const autoStartedUrl = useRef<string | null>(null)
  const isFileVideo = Boolean(playbackUrl) && !isEmbedVideo(playbackUrl)
  const showVideoPlaceholder =
    resolvingVideo || (isFileVideo && readyVideoUrl !== playbackUrl)

  const startPlayback = (video: HTMLVideoElement) => {
    if (autoStartedUrl.current === playbackUrl) return
    autoStartedUrl.current = playbackUrl
    video.play().catch(() => {
      // Browsers can refuse autoplay with sound: start muted instead.
      video.muted = true
      video.play().catch(() => undefined)
    })
  }

  useEffect(() => {
    if (!videoOpen || !resolveVideoUrl || !requestedUrl || failed) return
    if (resolved?.from === requestedUrl) return
    let cancelled = false
    resolveVideoUrl(requestedUrl)
      .then((url) => {
        if (!cancelled) setResolved({ from: requestedUrl, url })
      })
      .catch(() => {
        if (!cancelled) setFailedVideoUrl(requestedUrl)
      })
    return () => {
      cancelled = true
    }
  }, [videoOpen, resolveVideoUrl, requestedUrl, failed, resolved?.from])
  const hasVideo = Boolean(requestedUrl) && !trailing
  const canToggle = Boolean(description)

  const toggleExpanded = () => {
    if (!canToggle) return
    setExpanded((current) => !current)
  }

  return (
    <>
      <div
        aria-expanded={canToggle ? expanded : undefined}
        role={canToggle ? 'button' : undefined}
        tabIndex={canToggle ? 0 : undefined}
        className={cn(
          'flex shrink-0 overflow-hidden rounded-md border outline-none',
          tone.shell,
          canToggle &&
            'cursor-pointer focus-visible:ring-2 focus-visible:ring-blue-7',
          className,
        )}
        onClick={(event) => {
          if ((event.target as HTMLElement).closest('[data-info-card-ignore]'))
            return
          toggleExpanded()
        }}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return
          if (event.key !== 'Enter' && event.key !== ' ') return
          event.preventDefault()
          toggleExpanded()
        }}
      >
        {showAccent ? (
          <div className={cn('w-1 shrink-0', tone.accent)} />
        ) : null}
        <div className='min-w-0 flex-1'>
          <div className={cn('flex items-center', sizes.header)}>
            <Icon
              className={cn(sizes.icon, tone.iconClass)}
              name={icon || tone.icon}
            />
            <p className={cn('min-w-0 flex-1', sizes.title)} id={titleId}>
              {title}
            </p>
            {description && false ? (
              <button
                aria-expanded={expanded}
                type='button'
                className={cn(
                  'inline-flex shrink-0 items-center rounded-full border bg-surface shadow-xs transition-colors outline-none focus-visible:ring-2',
                  sizes.button,
                  tone.button,
                )}
                onClick={(event) => {
                  event.stopPropagation()
                  toggleExpanded()
                }}
              >
                <Icon
                  className={sizes.buttonIcon}
                  name={expanded ? 'lucide:chevron-up' : 'lucide:chevron-down'}
                />
                {expanded ? t`Read less` : t`Read more`}
              </button>
            ) : null}
            {trailing ? (
              <span className='shrink-0' data-info-card-ignore>
                {trailing}
              </span>
            ) : null}
            {hasVideo ? (
              <button
                aria-label={t`Play information video`}
                type='button'
                className={cn(
                  'inline-flex shrink-0 items-center justify-center rounded-full border border-primary-6 bg-surface text-primary-11 shadow-xs transition-colors hover:bg-primary-3 active:bg-primary-4',
                  sizes.videoButton,
                )}
                onClick={(event) => {
                  event.stopPropagation()
                  autoStartedUrl.current = null
                  setVideoOpen(true)
                }}
              >
                <Icon className='size-3.5' name='lucide:play' />
              </button>
            ) : null}
          </div>
          {description && expanded ? (
            <p className={cn('border-t', sizes.description, tone.divider)}>
              {description}
            </p>
          ) : null}
          {footer && expanded ? (
            <div
              className={cn('border-t', sizes.description, tone.divider)}
              data-info-card-ignore
            >
              {footer}
            </div>
          ) : null}
        </div>
      </div>
      {hasVideo ? (
        <Modal
          className='overflow-hidden rounded-2xl shadow-2xl'
          opened={videoOpen}
          width='calc(100vw - 48px)'
          onClose={() => setVideoOpen(false)}
        >
          <div className='flex h-[90dvh] flex-col'>
            <div className='flex shrink-0 items-center justify-between border-b border-gray-3 bg-surface px-5 py-3'>
              <h3 className='text-15 font-semibold text-gray-13'>{title}</h3>
              <button
                aria-label={t`Close`}
                className='inline-flex size-8 items-center justify-center rounded-lg text-gray-11 transition-colors hover:bg-gray-3 hover:text-gray-13 active:scale-95'
                type='button'
                onClick={() => setVideoOpen(false)}
              >
                <Icon className='size-4.5' name='lucide:x' />
              </button>
            </div>
            {playbackUrl || resolvingVideo ? (
              <div className='relative min-h-0 w-full flex-1 overflow-hidden bg-gray-12'>
                {playbackUrl && isEmbedVideo(playbackUrl) ? (
                  <iframe
                    allow='accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture'
                    className='absolute inset-0 h-full w-full'
                    src={embedSrc(playbackUrl)}
                    title={title}
                    allowFullScreen
                  />
                ) : null}
                {isFileVideo ? (
                  <video
                    className='absolute inset-0 h-full w-full object-contain'
                    key={playbackUrl}
                    src={playbackUrl}
                    controls
                    playsInline
                    onCanPlay={(event) => startPlayback(event.currentTarget)}
                    onError={() => setFailedVideoUrl(requestedUrl)}
                    onLoadedData={() => setReadyVideoUrl(playbackUrl)}
                  >
                    <track kind='captions' />
                  </video>
                ) : null}
                {showVideoPlaceholder ? (
                  <div
                    aria-busy='true'
                    aria-label={t`Loading video`}
                    className='absolute inset-0 flex animate-pulse flex-col bg-gray-12'
                    role='status'
                  >
                    <div className='flex flex-1 items-center justify-center'>
                      <div className='flex size-16 items-center justify-center rounded-full bg-gray-11/40'>
                        <Icon
                          className='size-7 animate-spin text-gray-4'
                          name='lucide:loader-circle'
                        />
                      </div>
                    </div>
                    <div className='flex items-center gap-3 px-5 pb-4'>
                      <div className='size-4 rounded-sm bg-gray-10/60' />
                      <div className='h-1.5 flex-1 rounded-full bg-gray-10/60' />
                      <div className='h-3 w-12 rounded-sm bg-gray-10/60' />
                      <div className='size-4 rounded-sm bg-gray-10/60' />
                    </div>
                  </div>
                ) : null}
              </div>
            ) : (
              <p className='bg-gray-2 py-12 text-center text-13 text-gray-11'>
                {t`Add a video for this step to play it here.`}
              </p>
            )}
          </div>
        </Modal>
      ) : null}
    </>
  )
}
