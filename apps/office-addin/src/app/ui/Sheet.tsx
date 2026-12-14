import { useEffect, useRef, type ReactNode } from 'react'

import { Icon } from './icons'

interface Props {
  title: ReactNode
  onClose: () => void
  children: ReactNode
  footer?: ReactNode
}

/** Bottom sheet over the task pane, as in the prototype: scrim, grab handle, title, close, body, optional footer. */
export function Sheet({ title, onClose, children, footer }: Props) {
  const box = useRef<HTMLDivElement>(null)

  // Guide §4.20: on open, the first field inside has the focus.
  useEffect(() => {
    box.current?.querySelector<HTMLElement>('input:not(:disabled), select:not(:disabled), textarea:not(:disabled)')?.focus()
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <>
      <div className="scrim" onClick={onClose} />
      <div className="sheet" role="dialog" aria-modal="true" ref={box}>
        <div className="grab" aria-hidden="true">
          <i />
        </div>
        <div className="shead">
          <h2>{title}</h2>
          <button className="ibtn" onClick={onClose} aria-label="Close" title="Close">
            <Icon name="x" size={20} />
          </button>
        </div>
        <div className="sbody">{children}</div>
        {footer && <div className="sfoot">{footer}</div>}
      </div>
    </>
  )
}
