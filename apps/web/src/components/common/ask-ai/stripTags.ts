/** Any HTML-like tag in a reply. */
export const TAG_RE = /<(\/?)([a-z][a-z0-9]*)\b[^>]*>/gi

/** Text without any tags (for the typing animation). */
export function stripTags(text: string): string {
  return (text || '').replace(/<br\s*\/?>/gi, '\n').replace(TAG_RE, '')
}
