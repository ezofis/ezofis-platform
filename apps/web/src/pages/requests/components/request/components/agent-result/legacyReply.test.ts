import { describe, expect, it } from 'vitest'
import {
  extractLegacyReply,
  legacyFieldForScreen,
  legacyReplyForScreen,
} from './legacyReply'

describe('legacyFieldForScreen', () => {
  it('maps the qualify and quote screens to the ticket fields', () => {
    expect(legacyFieldForScreen('qualify')).toBe('qualifyAgentResponse')
    expect(legacyFieldForScreen('quote')).toBe('quoteAgentResponse')
  })

  it('has no legacy field for other screens', () => {
    expect(legacyFieldForScreen('documents')).toBeNull()
    expect(legacyFieldForScreen(undefined)).toBeNull()
    expect(legacyFieldForScreen(null)).toBeNull()
  })
})

describe('extractLegacyReply', () => {
  it('pulls reply from a JSON string (the agent_data_validation shape)', () => {
    const raw = JSON.stringify({
      reply: '### NEEDS REVIEW\n\nBody',
      session_id: '38532',
    })
    expect(extractLegacyReply(raw)).toBe('### NEEDS REVIEW\n\nBody')
  })

  it('pulls reply from an already-parsed object', () => {
    expect(extractLegacyReply({ reply: '## Quote' })).toBe('## Quote')
  })

  it('treats a non-JSON string as the markdown itself', () => {
    expect(extractLegacyReply('plain **markdown** text')).toBe(
      'plain **markdown** text',
    )
  })

  it('returns null for empty, nullish, or reply-less JSON', () => {
    expect(extractLegacyReply(null)).toBeNull()
    expect(extractLegacyReply(undefined)).toBeNull()
    expect(extractLegacyReply('')).toBeNull()
    expect(extractLegacyReply('   ')).toBeNull()
    expect(extractLegacyReply(JSON.stringify({ session_id: 'x' }))).toBeNull()
    expect(extractLegacyReply({ reply: '   ' })).toBeNull()
    expect(extractLegacyReply(42)).toBeNull()
  })
})

describe('legacyReplyForScreen', () => {
  const ticket = {
    qualifyAgentResponse: JSON.stringify({ reply: '### Qualify result' }),
    quoteAgentResponse: JSON.stringify({ reply: '### Quote result' }),
  }

  it('returns the matching field reply for qualify and quote', () => {
    expect(legacyReplyForScreen(ticket, 'qualify')).toBe('### Qualify result')
    expect(legacyReplyForScreen(ticket, 'quote')).toBe('### Quote result')
  })

  it('returns null when there is no legacy field or no data', () => {
    expect(legacyReplyForScreen(ticket, 'documents')).toBeNull()
    expect(legacyReplyForScreen({}, 'qualify')).toBeNull()
    expect(legacyReplyForScreen(null, 'quote')).toBeNull()
  })
})
