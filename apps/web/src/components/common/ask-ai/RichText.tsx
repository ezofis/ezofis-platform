import { Fragment, type ReactNode } from 'react'
import { TAG_RE } from './stripTags'

/** Inline tags a reply may use for emphasis; every other tag is dropped. */
const STYLE_BY_TAG: Record<string, string> = {
  b: 'font-semibold',
  em: 'italic',
  i: 'italic',
  strong: 'font-semibold',
  u: 'underline',
}

/**
 * Renders bold / italic / underline / line breaks from a reply as React
 * elements. It never injects HTML, so a reply cannot add links, scripts or
 * styles of its own.
 */
export function RichText({ text }: { text: string }) {
  const parts: ReactNode[] = []
  const open: string[] = []
  let last = 0
  let key = 0

  const pushText = (value: string) => {
    if (!value) return
    const classes = Array.from(new Set(open.map((tag) => STYLE_BY_TAG[tag])))
    parts.push(
      classes.length ? (
        <span className={classes.join(' ')} key={key++}>
          {value}
        </span>
      ) : (
        <Fragment key={key++}>{value}</Fragment>
      ),
    )
  }

  for (const match of (text || '').matchAll(TAG_RE)) {
    pushText(text.slice(last, match.index))
    last = (match.index ?? 0) + match[0].length
    const closing = match[1] === '/'
    const tag = match[2].toLowerCase()
    if (tag === 'br') {
      parts.push(<br key={key++} />)
    } else if (STYLE_BY_TAG[tag]) {
      if (closing) {
        const at = open.lastIndexOf(tag)
        if (at !== -1) open.splice(at, 1)
      } else {
        open.push(tag)
      }
    }
  }
  pushText(text.slice(last))
  return <>{parts}</>
}
