import { api } from './client'

// The AI summary of a saved document, read exactly as V6's AI Summary page reads it
// (`apps/web/.../folders/utils/mapAiSummaryResponse.ts`). EZOFIS answers `POST …/ai-summary` with
// `{ output, creditConsumed }`. `output` is JSON text: `document_summary`, `key_facts_extracted`, `confidence_score`,
// `compliance_and_risk_assessment`, `ai_recommendations` and `supplier_trend_insight`. A plain-text output is the summary
// itself. V6 shows the header with the confidence, Document Summary and Key Facts Extracted; the compliance,
// recommendations and trend-insight cards are switched off there, and so are they here (they are parsed, for Copy).

export interface AiSummary {
  /** The document summary: plain text, or text with light HTML (b, u, i, em, strong, br, p). */
  summary: string
  /** 0–100; null when EZOFIS did not send one (V6 would show 0%). */
  confidence: number | null
  facts: { label: string; value: string }[]
  recommendations: string[]
  insight: string
  complianceText: string
  /** True when EZOFIS generated this summary now (AI credits used); false when it came from the cache. */
  generatedNow: boolean
}

type SummaryOutput = Record<string, unknown>

const humanizeKey = (key: string) =>
  key
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase())

function asText(value: unknown): string {
  if (value == null) return ''
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (Array.isArray(value)) {
    return value
      .map((v) => asText(v))
      .filter(Boolean)
      .join('\n')
  }
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value, null, 2)
    } catch {
      return ''
    }
  }
  return String(value)
}

function parseOutput(raw: unknown): SummaryOutput {
  if (!raw) return {}
  if (typeof raw === 'object') return raw as SummaryOutput
  const text = String(raw).trim()
  if (!text) return {}
  try {
    const parsed: unknown = JSON.parse(text)
    if (typeof parsed === 'string') {
      // JSON inside a JSON string.
      try {
        return JSON.parse(parsed) as SummaryOutput
      } catch {
        return { document_summary: parsed }
      }
    }
    return (parsed && typeof parsed === 'object' ? parsed : { document_summary: text }) as SummaryOutput
  } catch {
    return { document_summary: text }
  }
}

function mapFacts(facts: unknown): { label: string; value: string }[] {
  if (!facts) return []
  if (Array.isArray(facts)) {
    return facts
      .map((item, index) => {
        if (item == null) return null
        if (typeof item === 'string' || typeof item === 'number') return { label: `Fact ${index + 1}`, value: String(item) }
        if (typeof item === 'object') {
          const r = item as Record<string, unknown>
          const label = asText(r.label ?? r.key ?? r.name ?? `Fact ${index + 1}`)
          const value = asText(r.value ?? r.text ?? r.description ?? item)
          if (!value) return null
          return { label: label || `Fact ${index + 1}`, value }
        }
        return null
      })
      .filter((f): f is { label: string; value: string } => f !== null)
  }
  if (typeof facts === 'string') {
    const text = facts.trim()
    if (!text) return []
    try {
      return mapFacts(JSON.parse(text))
    } catch {
      return text
        .split(/\n+/)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => {
          const split = line.split(/[:：]/)
          return split.length > 1 ? { label: split[0]!.trim(), value: split.slice(1).join(':').trim() } : { label: 'Fact', value: line }
        })
    }
  }
  if (typeof facts === 'object') {
    return Object.entries(facts as Record<string, unknown>)
      .map(([key, value]) => {
        const text = asText(value)
        return text ? { label: humanizeKey(key), value: text } : null
      })
      .filter((f): f is { label: string; value: string } => f !== null)
  }
  return []
}

function mapRecommendations(value: unknown): string[] {
  if (!value) return []
  if (Array.isArray(value)) return value.map((v) => asText(v)).filter(Boolean)
  const text = asText(value)
  if (!text) return []
  try {
    return mapRecommendations(JSON.parse(text))
  } catch {
    return text
      .split(/\n+/)
      .map((line) => line.replace(/^[-•›]\s*/, '').trim())
      .filter(Boolean)
  }
}

/** Reads EZOFIS's `output` the way V6 does. */
export function parseAiSummary(output: unknown, generatedNow = false): AiSummary {
  const parsed = parseOutput(output)
  const confidenceRaw = parsed.confidence_score
  const confidenceNumber = Number(confidenceRaw)
  const assessment = parsed.compliance_and_risk_assessment
  const complianceIsText = typeof assessment === 'string' && !assessment.trim().startsWith('{') && !assessment.trim().startsWith('[')
  return {
    summary: asText(parsed.document_summary),
    confidence: confidenceRaw == null || confidenceRaw === '' || !Number.isFinite(confidenceNumber) ? null : Math.max(0, Math.min(100, Math.round(confidenceNumber))),
    facts: mapFacts(parsed.key_facts_extracted),
    recommendations: mapRecommendations(parsed.ai_recommendations ?? parsed.recommendations),
    insight: asText(parsed.supplier_trend_insight),
    complianceText: complianceIsText ? asText(assessment) : '',
    generatedNow,
  }
}

/** Plain text of any text that may hold light HTML (b, u, i, em, strong, br, p): tags removed, line breaks kept. */
export function stripHtml(text: string): string {
  return text
    .replace(/<\s*br\s*\/?>/gi, '\n')
    .replace(/<\/\s*p\s*>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** The summary as plain text for Copy and Insert: summary, then each fact (as V6's Copy does), then the insight. */
export function summaryText(s: AiSummary): string {
  const facts = s.facts.map((f) => stripHtml(f.value)).filter(Boolean)
  return [stripHtml(s.summary), facts.join('\n'), stripHtml(s.insight)].filter(Boolean).join('\n\n')
}

/**
 * The AI summary of one saved document: `POST /api/repositories/{repo}/items/{item}/ai-summary?language=en`, as V6 asks
 * for it (cached by EZOFIS; the AI runs, and uses credits, only the first time). Can take a while on a cache miss.
 */
export async function fetchAiSummary(repositoryId: string, itemId: string, language = 'en'): Promise<AiSummary> {
  const { data } = await api.post(`/repositories/${repositoryId}/items/${itemId}/ai-summary`, {}, { timeout: 180_000, params: { language }, headers: { 'Accept-Language': language } })
  const payload = (data?.data ?? data) as { output?: unknown; Output?: unknown; creditConsumed?: unknown; CreditConsumed?: unknown } | string | undefined
  const output = typeof payload === 'string' ? payload : (payload?.output ?? payload?.Output)
  const generated = typeof payload === 'object' && payload ? Boolean(payload.creditConsumed ?? payload.CreditConsumed) : false
  return parseAiSummary(output, generated)
}
