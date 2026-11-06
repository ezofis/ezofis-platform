/**
 * Natural-language detection for the two actions that open the in-chat
 * workflow experience (the form, document upload and request lookup that
 * WorkflowChatPage renders). It returns the exact action names that page
 * expects, so "raise new request" behaves like the "Initiate workflow" button.
 */
export type WorkflowIntent = 'Initiate workflow' | 'Show my pending requests'

const QUESTION_START =
  /^(how|what|which|who|where|when|why|is|are|was|were|did|does|do|can you tell|tell me)\b/
const RECORD_ID = /\b[a-z]{2,5}-?\d{2,}\b/
const THING = String.raw`(?:workflow|work flow|req\w{2,7}|ticket)`
const START_VERB = String.raw`(?:start|initiate|begin|launch|raise|submit|create|kick off|open|file|make|add|do)`

const NEW_THING = new RegExp(
  String.raw`^(?:a |an |the )?new ${THING}(?: ${THING})?$`,
)
const START_NEW = new RegExp(
  String.raw`\b${START_VERB}\b(?:\s+(?:a|an|the|my|me|new|another|one|up|off))*\s+${THING}(?:\s+${THING})?\b`,
)
const WANT_TO = new RegExp(
  String.raw`\b(?:want|need|like|wish|have|going|plan|trying)\s+to\s+${START_VERB}\b[^.?!]{0,30}\b${THING}\b`,
)
const PENDING = new RegExp(
  String.raw`^(?:(?:show|list|track|view|see|check|open|display)\s+)?(?:me\s+)?(?:all\s+)?(?:my|pending|open)(?:\s+(?:pending|open))?\s+req\w{2,7}$`,
)

export function detectWorkflowIntent(input: string): WorkflowIntent | null {
  const text = (input || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!text || text.length > 80) return null
  if (QUESTION_START.test(text) || RECORD_ID.test(text)) return null
  if (PENDING.test(text)) return 'Show my pending requests'
  if (NEW_THING.test(text) || START_NEW.test(text) || WANT_TO.test(text)) {
    return 'Initiate workflow'
  }
  return null
}
