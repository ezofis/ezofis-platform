// "This document" / "This email" questions that are not a summary: the paragraphs of the open document or email that
// answer them, found by their words. Runs in the task pane: no AI credits, and it works before anything is saved to
// EZOFIS. Shared by Word (the document's text) and Outlook (the email's body).

export interface Passage {
  /** 1-based number among the document's non-empty paragraphs. */
  number: number
  text: string
}

const STOP = new Set(
  'a an and are as at be by can could do does document for from has have how i in is it its me my of on or our please show tell than that the their there this to us was we what when where which who will with would you your'.split(
    ' ',
  ),
)

/** Words that mean the same thing in contracts and invoices. */
const ALSO: Record<string, string[]> = {
  notic: ['termin', 'cancel'],
  termin: ['notic', 'cancel'],
  cancel: ['termin', 'notic'],
  pay: ['payment', 'invoice', 'paid'],
  payment: ['pay', 'invoice', 'paid'],
  expir: ['term', 'end', 'renew'],
  renew: ['term', 'expir'],
  cost: ['price', 'fee', 'value', 'amount'],
  price: ['cost', 'fee', 'value', 'amount'],
  amount: ['total', 'price', 'cost', 'sum'],
  total: ['amount', 'sum'],
  due: ['pay', 'payment', 'deadline'],
}

/** Lower case, simple endings removed: "terminate", "terminates" and "termination" all become "termin". */
export function stem(word: string): string {
  const w = word.toLowerCase()
  if (w.length <= 4) return w
  return w.replace(/(ations|ation|ates|ated|ating|ate|ions|ion|ing|ed|es|s)$/, '').replace(/e$/, '')
}

export function words(text: string): string[] {
  return (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => !STOP.has(w)).map(stem)
}

function matches(stems: Set<string>, term: string): boolean {
  for (const s of stems) if (s === term || (term.length >= 5 && s.startsWith(term)) || (s.length >= 5 && term.startsWith(s))) return true
  return false
}

/**
 * The (at most `max`) paragraphs that share the most words with the question, in document order. A paragraph
 * counts each question word once; words with the same meaning count half. Nothing when no paragraph shares a word.
 */
export function findPassages(documentText: string, question: string, max = 2): Passage[] {
  const terms = [...new Set(words(question))]
  if (!terms.length) return []
  const paragraphs = documentText
    .split(/[\r\n\v]+/)
    .map((p) => p.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
  const scored = paragraphs.map((text, i) => {
    const stems = new Set(words(text))
    let score = 0
    for (const t of terms) {
      if (matches(stems, t)) score += 1
      else if ((ALSO[t] ?? []).some((a) => matches(stems, a))) score += 0.5
    }
    return { number: i + 1, text, score, heading: text.length < 40 }
  })
  // A heading with the same words is less useful than the clause under it: headings only when nothing else matches.
  const body = scored.filter((s) => !s.heading && s.score >= 0.5)
  const pool = body.length ? body : scored
  const best = Math.max(0, ...pool.map((s) => s.score))
  if (best < 0.5) return []
  return pool
    .filter((s) => s.score >= Math.max(0.5, best - 0.5))
    .sort((a, b) => b.score - a.score || a.number - b.number)
    .slice(0, max)
    .sort((a, b) => a.number - b.number)
    .map(({ number, text }) => ({ number, text }))
}

/** A long paragraph, shortened for the answer bubble. */
export function quote(text: string, max = 400): string {
  return text.length <= max ? text : `${text.slice(0, max).replace(/\s+\S*$/, '')}…`
}
