/**
 * Search params of the agent detail route (`/agents/$slug/$tab`).
 * `?case=<id>`: the Try it tab fills its inputs from that test case (the
 * Evaluation tab links a failed case here). Anything else is dropped.
 */
export interface AgentTabSearch {
  case?: string
}

const CASE_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const validateAgentTabSearch = (
  search: Record<string, unknown>,
): AgentTabSearch =>
  typeof search.case === 'string' && CASE_ID.test(search.case)
    ? { case: search.case }
    : {}
