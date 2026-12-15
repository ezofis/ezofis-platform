import type { ReactNode } from 'react'
import { useLingui } from '@lingui/react/macro'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import Icon from '@/components/base/icon/Icon'
import Modal from '@/components/base/Modal'
import Popover from '@/components/base/Popover'
import cn from '@/utils/cn'
import {
  DEFAULT_INFO_VIDEO_URL,
  embedSrc,
  isEmbedVideo,
} from '@/utils/infoVideo'

interface Props {
  description: string
  title: string
  /** Places the row the icon hangs from, e.g. to take back a flex gap. */
  className?: string
  /** Shown under the description, e.g. a call to action. */
  footer?: ReactNode
  /** Keep the icon in the page (above the content) instead of in the top bar, e.g. inside a full screen overlay. */
  inline?: boolean
  /**
   * Where the icon sits. `avatar` (default): at the page's right edge, on the first label's row.
   * `title`: right after the page title (put it beside the title). `step`: at the right end of the
   * active step in the wizard's step list.
   */
  placement?: 'avatar' | 'step' | 'title'
  videoUrl?: string
  /** Turns videoUrl into a playable URL (for example a signed link). */
  resolveVideoUrl?: (url: string) => Promise<string>
}

/** The icon button's width and height, in px. */
const ICON_SIZE = 32

/** Space kept between the icon and the step list's right edge, in px. */
const STEP_LIST_GAP = 16

/** Long enough to move the pointer from the icon onto the card. */
const CLOSE_DELAY_MS = 200

/**
 * Page help as a floating icon at the right of the first control's label. Hover
 * (or focus) shows a card with the title, description and video; a click keeps
 * it open. Takes no height: put it straight above the content it explains.
 */
export default function HelpHint({
  className,
  description,
  footer,
  inline,
  placement = 'avatar',
  resolveVideoUrl,
  title,
  videoUrl,
}: Props) {
  const { t } = useLingui()
  const [hovered, setHovered] = useState(false)
  const [pinned, setPinned] = useState(false)
  const closeTimer = useRef<number | undefined>(undefined)
  const [videoOpen, setVideoOpen] = useState(false)
  const opened = hovered || pinned || videoOpen
  const requestedUrl = videoUrl || DEFAULT_INFO_VIDEO_URL
  const { failed, playbackUrl } = usePlaybackUrl(
    requestedUrl,
    resolveVideoUrl,
    videoOpen,
  )
  // The icon hangs straight below the avatar, on the first label's row.
  const rowRef = useRef<HTMLDivElement>(null)
  const [left, setLeft] = useState<null | number>(null)
  useLayoutEffect(() => {
    const row = rowRef.current
    if (!row || inline) return
    const place = () => {
      const avatar = document.querySelector('[data-topbar-avatar]')
      if (!avatar) return setLeft(null)
      const at = avatar.getBoundingClientRect()
      setLeft(
        at.left +
          at.width / 2 -
          row.getBoundingClientRect().left -
          ICON_SIZE / 2,
      )
    }
    place()
    window.addEventListener('resize', place)
    const observer = new ResizeObserver(place)
    observer.observe(row)
    return () => {
      window.removeEventListener('resize', place)
      observer.disconnect()
    }
  }, [inline])

  // At the active step: the icon is fixed to the screen, at the right end of the step list.
  const [stepPos, setStepPos] = useState<null | { left: number; top: number }>(
    null,
  )
  useLayoutEffect(() => {
    if (placement !== 'step' || inline) return
    const place = () => {
      const step = document.querySelector(
        '[data-wizard-stepper] [data-status="active"]',
      )
      if (!step) return setStepPos(null)
      const at = step.getBoundingClientRect()
      const right = (step.closest('aside') ?? step).getBoundingClientRect()
        .right
      setStepPos({ left: right - ICON_SIZE - STEP_LIST_GAP, top: at.top })
    }
    place()
    // The steps scale in when the page opens: measure again once they have settled.
    const timers = [300, 700, 1300].map((ms) => window.setTimeout(place, ms))
    window.addEventListener('resize', place)
    return () => {
      timers.forEach(window.clearTimeout)
      window.removeEventListener('resize', place)
    }
  }, [inline, placement])

  const show = () => {
    window.clearTimeout(closeTimer.current)
    setHovered(true)
  }
  const hideSoon = () => {
    window.clearTimeout(closeTimer.current)
    closeTimer.current = window.setTimeout(() => {
      // A full screen video takes the pointer off the card: keep it.
      if (!document.fullscreenElement && !videoOpen) setHovered(false)
    }, CLOSE_DELAY_MS)
  }
  const close = () => {
    window.clearTimeout(closeTimer.current)
    setHovered(false)
    setPinned(false)
  }
  useEffect(() => () => window.clearTimeout(closeTimer.current), [])

  const playFullScreen = () => {
    window.clearTimeout(closeTimer.current)
    setPinned(true)
    setVideoOpen(true)
  }

  const hint = (
    <>
      <Popover
        offset={8}
        opened={opened}
        radius='lg'
        width={380}
        position={
          placement === 'step'
            ? 'right-start'
            : placement === 'title'
              ? 'bottom-start'
              : 'bottom-end'
        }
        target={
          <div className='relative' onMouseEnter={show} onMouseLeave={hideSoon}>
            {/* Soft shadow on the "ground" below the floating icon. */}
            <span
              aria-hidden
              className={cn(
                'pointer-events-none absolute top-full left-1/2 mt-2 h-1.5 w-6 -translate-x-1/2 rounded-full bg-primary-9/25 blur-[3px]',
                !opened &&
                  'animate-[help-shadow_1.8s_ease-in-out_infinite] motion-reduce:animate-none',
              )}
            />
            <button
              aria-expanded={opened}
              aria-label={t`Show help`}
              type='button'
              className={cn(
                cn(placement === 'title' ? 'size-7' : 'size-8'),
                'relative inline-flex cursor-pointer items-center justify-center rounded-full border border-primary-5 bg-surface text-primary-11 shadow-[0_2px_8px_-1px] shadow-primary-9/20 transition-colors outline-none hover:bg-primary-3 focus-visible:ring-2 focus-visible:ring-primary-7 active:bg-primary-4',
                !opened &&
                  'animate-[help-float_1.8s_ease-in-out_infinite] motion-reduce:animate-none',
              )}
              onClick={() => (pinned ? close() : setPinned(true))}
              onFocus={show}
              onKeyDown={(event) => {
                if (event.key === 'Escape') close()
              }}
            >
              <Icon className='size-4.5' name='lucide:circle-help' />
            </button>
          </div>
        }
        onChange={(next) => {
          if (!next) close()
        }}
      >
        {opened ? (
          <div
            className='animate-in fade-in slide-in-from-top-1 overflow-hidden rounded-2xl duration-200'
            onMouseEnter={show}
            onMouseLeave={hideSoon}
            // Using the card (playing the video) keeps it open.
            onPointerDown={() => setPinned(true)}
          >
            <div className='flex items-center gap-3 bg-primary-3 px-5 py-3.5'>
              <span className='inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-surface text-primary-11 shadow-xs'>
                <Icon className='size-4.5' name='lucide:circle-help' />
              </span>
              <p className='min-w-0 flex-1 text-14 leading-snug font-semibold text-gray-13'>
                {title}
              </p>
              <button
                aria-label={t`Play information video`}
                className='inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full border border-primary-6 bg-surface text-primary-11 shadow-xs transition-colors hover:bg-primary-2 active:bg-primary-4'
                type='button'
                onClick={playFullScreen}
              >
                <Icon className='size-3.5' name='lucide:play' />
              </button>
              <button
                aria-label={t`Close`}
                className='inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-gray-11 transition-colors hover:bg-primary-4 hover:text-gray-13 active:scale-95'
                type='button'
                onClick={close}
              >
                <Icon className='size-4' name='lucide:x' />
              </button>
            </div>
            <div className='flex flex-col gap-4 px-5 py-5'>
              <TypedText
                className='text-13 leading-6 text-gray-11'
                text={description}
              />
              {footer ? (
                <div className='border-t border-gray-3 pt-4 text-12 leading-5 text-gray-12'>
                  {footer}
                </div>
              ) : null}
            </div>
          </div>
        ) : null}
      </Popover>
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
              className='inline-flex size-8 cursor-pointer items-center justify-center rounded-lg text-gray-11 transition-colors hover:bg-gray-3 hover:text-gray-13 active:scale-95'
              type='button'
              onClick={() => setVideoOpen(false)}
            >
              <Icon className='size-4.5' name='lucide:x' />
            </button>
          </div>
          <div className='relative min-h-0 w-full flex-1 overflow-hidden bg-gray-12'>
            <VideoPlayer
              playbackUrl={playbackUrl}
              title={title}
              autoPlay
              onFailed={failed}
            />
          </div>
        </div>
      </Modal>
    </>
  )

  if (placement === 'title' && !inline)
    return <span className='inline-flex shrink-0'>{hint}</span>

  if (placement === 'step' && !inline && stepPos)
    return createPortal(
      <div className='fixed z-40' style={stepPos}>
        {hint}
      </div>,
      document.body,
    )

  return (
    <div
      className={cn('pointer-events-none relative z-20 h-0', className)}
      ref={rowRef}
    >
      <div
        style={left === null ? undefined : { left }}
        className={cn(
          'pointer-events-auto absolute -top-0.5',
          left === null && 'right-0',
        )}
      >
        {hint}
      </div>
    </div>
  )
}

/**
 * The video's playable URL, worked out when the player is opened. A video that
 * cannot be loaded falls back to the common video.
 */
function usePlaybackUrl(
  url: string,
  resolveVideoUrl: ((url: string) => Promise<string>) | undefined,
  enabled: boolean,
) {
  const [failedUrl, setFailedUrl] = useState<null | string>(null)
  const [resolved, setResolved] = useState<null | {
    from: string
    url: string
  }>(null)
  const source = failedUrl === url ? DEFAULT_INFO_VIDEO_URL : url

  useEffect(() => {
    if (!enabled || !resolveVideoUrl || resolved?.from === source) return
    let cancelled = false
    resolveVideoUrl(source)
      .then((next) => {
        if (!cancelled) setResolved({ from: source, url: next })
      })
      .catch(() => {
        if (!cancelled) setFailedUrl(url)
      })
    return () => {
      cancelled = true
    }
  }, [enabled, resolveVideoUrl, resolved?.from, source, url])

  const playbackUrl = resolveVideoUrl
    ? resolved?.from === source
      ? resolved.url
      : ''
    : source
  return { playbackUrl, failed: () => setFailedUrl(url) }
}

/** Plays a link or file video; fills its parent. */
function VideoPlayer({
  autoPlay,
  playbackUrl,
  title,
  onFailed,
}: {
  autoPlay?: boolean
  playbackUrl: string
  title: string
  onFailed: () => void
}) {
  const { t } = useLingui()
  if (!playbackUrl) {
    return (
      <div
        aria-label={t`Loading video`}
        className='absolute inset-0 flex items-center justify-center'
        role='status'
      >
        <Icon
          className='size-6 animate-spin text-gray-4'
          name='lucide:loader-circle'
        />
      </div>
    )
  }
  return isEmbedVideo(playbackUrl) ? (
    <iframe
      allow='autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture'
      className='absolute inset-0 h-full w-full'
      src={embedSrc(playbackUrl)}
      title={title}
      allowFullScreen
    />
  ) : (
    <video
      autoPlay={autoPlay}
      className='absolute inset-0 h-full w-full object-contain'
      key={playbackUrl}
      src={playbackUrl}
      controls
      playsInline
      onError={onFailed}
    >
      <track kind='captions' />
    </video>
  )
}

/** Pause between typed characters, in ms. */
const TYPE_TICK_MS = 18

/** The most time the typing may take, in ms, however long the text. */
const TYPE_MAX_MS = 2500

/**
 * Types the text out as the card opens. The not yet typed part stays in place
 * (hidden), so the card does not grow while it types.
 */
function TypedText({ className, text }: { className?: string; text: string }) {
  const [count, setCount] = useState(0)

  useEffect(() => {
    const reduceMotion = window.matchMedia?.(
      '(prefers-reduced-motion: reduce)',
    ).matches
    if (reduceMotion) {
      setCount(text.length)
      return
    }
    setCount(0)
    const perTick = Math.max(
      1,
      Math.ceil(text.length / (TYPE_MAX_MS / TYPE_TICK_MS)),
    )
    const timer = window.setInterval(() => {
      setCount((current) => {
        const next = Math.min(text.length, current + perTick)
        if (next >= text.length) window.clearInterval(timer)
        return next
      })
    }, TYPE_TICK_MS)
    return () => window.clearInterval(timer)
  }, [text])

  return (
    <p className={className}>
      {text.slice(0, count)}
      <span aria-hidden={count < text.length} className='invisible'>
        {text.slice(count)}
      </span>
    </p>
  )
}
