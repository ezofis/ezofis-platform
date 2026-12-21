import { Tooltip } from '@mantine/core'
import { useEffect, useState } from 'react'

interface Tip {
  rect: DOMRect
  text: string
}

const HELD = 'data-app-title'
/** For places where a title would not work (SVG text): the browser never shows this one itself. */
const OWN = 'data-tooltip'
const OPEN_DELAY = 300

/**
 * Shows the app's tooltip, not the browser's, for any element with a `title` attribute.
 * Mounted once at the root. While the pointer rests on such an element its `title` is moved to
 * `data-app-title` (so the browser has nothing to show) and put back when the pointer leaves,
 * so screen readers and React keep the attribute. `data-tooltip` is read the same way and needs no moving.
 * Prefer `<Tooltip>` in new code; this covers the rest.
 */
const TitleTooltips = () => {
  const [tip, setTip] = useState<null | Tip>(null)

  useEffect(() => {
    let current: Element | null = null
    let timer: number | undefined

    const release = () => {
      window.clearTimeout(timer)
      if (current) {
        const held = current.getAttribute(HELD)
        // React may have set a new title meanwhile; keep that one.
        if (held !== null && !current.hasAttribute('title'))
          current.setAttribute('title', held)
        current.removeAttribute(HELD)
      }
      current = null
      setTip(null)
    }

    const onOver = (event: PointerEvent) => {
      if (event.pointerType === 'touch') return
      const target = event.target instanceof Element ? event.target : null
      const element = target?.closest(`[title], [${HELD}], [${OWN}]`) ?? null
      if (element === current) return
      release()
      if (!element || element.tagName === 'IFRAME') return
      const ownText = element.getAttribute(OWN)
      const text = ownText ?? element.getAttribute('title') ?? ''
      if (!text.trim()) return
      if (ownText === null) {
        element.setAttribute(HELD, text)
        element.removeAttribute('title')
      }
      current = element
      timer = window.setTimeout(() => {
        if (current === element && element.isConnected)
          setTip({ rect: element.getBoundingClientRect(), text: text.trim() })
      }, OPEN_DELAY)
    }

    const onOut = (event: PointerEvent) => {
      if (!current) return
      const to = event.relatedTarget
      if (to instanceof Node && current.contains(to)) return
      release()
    }

    document.addEventListener('pointerover', onOver, true)
    document.addEventListener('pointerout', onOut, true)
    document.addEventListener('pointerdown', release, true)
    document.addEventListener('keydown', release, true)
    window.addEventListener('scroll', release, true)
    window.addEventListener('blur', release)
    return () => {
      release()
      document.removeEventListener('pointerover', onOver, true)
      document.removeEventListener('pointerout', onOut, true)
      document.removeEventListener('pointerdown', release, true)
      document.removeEventListener('keydown', release, true)
      window.removeEventListener('scroll', release, true)
      window.removeEventListener('blur', release)
    }
  }, [])

  if (!tip) return null
  const { rect } = tip

  return (
    <Tooltip
      arrowOffset={8}
      arrowRadius={1.5}
      arrowSize={6}
      label={tip.text}
      zIndex={1000000}
      multiline
      opened
      withArrow
      classNames={{
        tooltip:
          'max-w-80 rounded bg-gray-12 px-2 py-1 text-xs break-words whitespace-pre-line text-gray-0',
      }}
    >
      {/* An invisible box over the hovered element, for the tooltip to point at; its place is only known at run time. */}
      <div
        className='pointer-events-none fixed'
        key={`${rect.left},${rect.top},${rect.width},${rect.height}`}
        aria-hidden
        style={{
          height: rect.height,
          left: rect.left,
          top: rect.top,
          width: rect.width,
        }}
      />
    </Tooltip>
  )
}

TitleTooltips.displayName = 'TitleTooltips'
export default TitleTooltips
