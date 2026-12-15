import { Fragment, type ReactNode } from 'react'

// AI text can carry light formatting (<b>, <u>, <i>, <em>, <strong>, <br>, <p>). It is shown as real elements built from
// a parsed copy, never as injected HTML: every other tag (scripts, links, images, styles) and every attribute is dropped,
// keeping only the text inside.

const ALLOWED = new Set(['b', 'strong', 'u', 'i', 'em', 'br', 'p'])

export function hasHtml(text: string): boolean {
  return /<\/?[a-z][\s\S]*>/i.test(text)
}

function nodes(parent: Node, keyPrefix: string): ReactNode[] {
  return [...parent.childNodes].map((node, i) => {
    const key = `${keyPrefix}.${i}`
    if (node.nodeType === Node.TEXT_NODE) return <Fragment key={key}>{node.textContent}</Fragment>
    if (node.nodeType !== Node.ELEMENT_NODE) return null
    const tag = (node as Element).tagName.toLowerCase()
    // Script and style contents are code, not text: dropped with the tag.
    if (tag === 'script' || tag === 'style') return null
    const kids = nodes(node, key)
    if (!ALLOWED.has(tag)) return <Fragment key={key}>{kids}</Fragment>
    if (tag === 'br') return <br key={key} />
    const Tag = tag as 'b' | 'strong' | 'u' | 'i' | 'em' | 'p'
    return <Tag key={key}>{kids}</Tag>
  })
}

export function RichText({ text, className }: { text: string; className?: string }) {
  if (!hasHtml(text)) return <span className={className}>{text}</span>
  const doc = new DOMParser().parseFromString(text, 'text/html')
  return <span className={className}>{nodes(doc.body, 'r')}</span>
}
