/** Helpers for the PDF template library (Settings › PDF Templates). */

/** "Customer Quote (EU)" → "customer_quote_eu": the template's technical name. */
export const templateSlug = (name: string) =>
  name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60)

/** Readable name from a template's technical name: "customer_quote" → "Customer Quote". */
export const nameFromSlug = (slug: unknown) =>
  String(slug || '')
    .replace(/[_-]+/g, ' ')
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase())

/** Name not already in `taken` (case-insensitive): "Quote", "Quote 2", ... */
export const freeName = (base: string, taken: Iterable<string>) => {
  const used = new Set([...taken].map((n) => n.trim().toLowerCase()))
  const clean = base.trim()
  if (!used.has(clean.toLowerCase())) return clean
  let i = 2
  while (used.has(`${clean} ${i}`.toLowerCase())) i += 1
  return `${clean} ${i}`
}
