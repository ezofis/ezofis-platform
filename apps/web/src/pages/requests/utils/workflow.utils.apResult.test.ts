import { describe, expect, it } from 'vitest'
import {
  isAccountsPayableWorkflow,
  isApResultAgentBlock,
} from './workflow.utils'

const agentBlock = (
  agentNode: unknown,
  where: 'data' | 'settings' = 'settings',
) => ({
  id: 'act-agent',
  type: 'AGENT',
  [where]: { agentNode },
})

const workflow = (...blocks: unknown[]) => ({
  workflowJson: { blocks: [{ id: 'start', type: 'START' }, ...blocks] },
})

describe('isApResultAgentBlock', () => {
  it('is true only for an AGENT block whose node has apResult enabled', () => {
    expect(
      isApResultAgentBlock(
        agentBlock({ agentSlug: 'ap', apResult: { enabled: true } }),
      ),
    ).toBe(true)
    expect(
      isApResultAgentBlock(
        agentBlock({ agentSlug: 'ap', apResult: { enabled: true } }, 'data'),
      ),
    ).toBe(true)
    expect(
      isApResultAgentBlock(
        agentBlock({ agentSlug: 'ap', apResult: { enabled: false } }),
      ),
    ).toBe(false)
    expect(isApResultAgentBlock(agentBlock({ agentSlug: 'ftl-qualify' }))).toBe(
      false,
    )
    expect(
      isApResultAgentBlock({
        type: 'APPROVAL',
        settings: { agentNode: { apResult: { enabled: true } } },
      }),
    ).toBe(false)
    expect(isApResultAgentBlock(null)).toBe(false)
  })
})

describe('isAccountsPayableWorkflow', () => {
  it('keeps the AP Agent workflow', () => {
    expect(
      isAccountsPayableWorkflow(workflow({ id: 'ap', type: 'AP_AGENT' })),
    ).toBe(true)
  })

  it('includes a workflow whose generic agent node writes the AP result', () => {
    expect(
      isAccountsPayableWorkflow(
        workflow(
          agentBlock({
            agentSlug: 'ap-generic',
            apResult: { enabled: true, path: 'ap_result' },
          }),
        ),
      ),
    ).toBe(true)
  })

  it('leaves every other agent workflow generic (FTL, apResult off)', () => {
    expect(
      isAccountsPayableWorkflow(
        workflow(agentBlock({ agentSlug: 'ftl-qualify' })),
      ),
    ).toBe(false)
    expect(
      isAccountsPayableWorkflow(
        workflow(
          agentBlock({ agentSlug: 'ap-generic', apResult: { enabled: false } }),
        ),
      ),
    ).toBe(false)
    expect(
      isAccountsPayableWorkflow(workflow({ id: 'approve', type: 'APPROVAL' })),
    ).toBe(false)
    expect(isAccountsPayableWorkflow(null)).toBe(false)
  })
})
