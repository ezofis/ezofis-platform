import { api } from './client'
import { summaryText, type AiSummary } from './summary'

/** One answer from the EZOFIS AI assistant, reduced to what the task pane shows. */
export interface AssistantAnswer {
  /** Plain text paragraphs and bullet lines, in order. */
  paragraphs: string[]
  bullets: string[]
  /** Documents and requests the answer is based on. */
  sources: AssistantSource[]
  /** AI summaries of saved documents, shown as V6's AI Summary results (header with confidence, Document Summary, Key Facts). */
  summaries?: { title: string; data: AiSummary }[]
  /** A notice rather than an answer (e.g. "This email hasn't been saved…"), with one button: no Insert or Copy. */
  action?: { label: string; run: () => void }
}

export interface AssistantSource {
  label: string
  /** Word: text in the open document; the chip selects it there instead of searching EZOFIS. */
  find?: string
  /** Outlook: the open email. A label only: Outlook cannot highlight text in an email being read. */
  local?: boolean
}

type Block =
  | { type: 'paragraph'; text?: string }
  | { type: 'bullets'; title?: string; items?: { label?: string; value?: unknown }[] }
  | { type: string; [key: string]: unknown }

/**
 * Reads `chatbot_result` from `POST /api/repositories/assistant/chatbot`:
 * `{ conversation: [{role, content}], text: { blocks: [...] }, hits: [...] }`.
 */
export function parseAssistantAnswer(data: unknown): AssistantAnswer {
  const d = (data ?? {}) as {
    conversation?: { role?: string; content?: string }[]
    text?: { blocks?: Block[] }
    hits?: Record<string, unknown>[]
  }
  const blocks = Array.isArray(d.text?.blocks) ? d.text!.blocks! : []
  const paragraphs: string[] = []
  const bullets: string[] = []
  for (const block of blocks) {
    if (block.type === 'paragraph' && typeof block.text === 'string' && block.text.trim()) paragraphs.push(block.text.trim())
    if (block.type === 'bullets' && Array.isArray(block.items)) {
      for (const item of block.items as { label?: string; value?: unknown }[]) {
        const line = [item.label, item.value].filter((x) => x !== undefined && x !== null && String(x).trim()).join(': ')
        if (line) bullets.push(line)
      }
    }
  }
  if (!paragraphs.length) {
    const reply = [...(d.conversation ?? [])].reverse().find((m) => m.role === 'assistant')?.content
    if (reply?.trim()) paragraphs.push(reply.trim())
  }
  const seen = new Set<string>()
  const sources: AssistantSource[] = []
  for (const hit of Array.isArray(d.hits) ? d.hits : []) {
    const label = [hit.ifileName, hit.entity_name, hit.name, hit.requestNo].find((x) => typeof x === 'string' && x.trim()) as
      | string
      | undefined
    if (label && !seen.has(label)) {
      seen.add(label)
      sources.push({ label })
    }
    if (sources.length === 4) break
  }
  return { paragraphs, bullets, sources }
}

/** Plain text of an answer, for Copy and Insert into reply. */
export function answerText(answer: AssistantAnswer): string {
  return [...answer.paragraphs, ...answer.bullets.map((b) => `• ${b}`)].join('\n')
}

/**
 * Asks the EZOFIS assistant about everything the signed-in user can access. The API runs it as this user
 * (their own token), so it only sees their files. Costs 1 AI credit per answer.
 */
export async function askAssistant(message: string, sessionId: string): Promise<AssistantAnswer> {
  const { data } = await api.post('/repositories/assistant/chatbot', {
    actionFrom: 'Repository',
    message,
    sessionId,
    specificId: null,
  })
  return parseAssistantAnswer(data)
}

/**
 * An answer made of AI summaries of saved documents. `summaries` is what the screen shows; the plain text (title, summary
 * and facts) is in `paragraphs` too, so Copy and Insert work as for any answer.
 */
export function summaryAnswer(items: { title: string; data: AiSummary }[], sources: AssistantSource[] = []): AssistantAnswer {
  const paragraphs = items.flatMap((item) => [items.length > 1 ? `${item.title}:` : '', summaryText(item.data) || 'No summary available.'].filter(Boolean))
  return { paragraphs, bullets: [], sources, summaries: items }
}

