import { describe, expect, it } from 'vitest'
import { PROMPT_AGENT_EXAMPLES } from './promptAgentExamples'

describe('PROMPT_AGENT_EXAMPLES', () => {
  it.each(['contract', 'invoice', 'purchase_order'] as const)(
    '%s ends with valid JSON, so its answer format needs no AI call',
    (id) => {
      const { prompt } = PROMPT_AGENT_EXAMPLES[id]
      const sample = JSON.parse(prompt.slice(prompt.indexOf('{')))
      expect(Object.keys(sample).length).toBeGreaterThan(5)
    },
  )
})
