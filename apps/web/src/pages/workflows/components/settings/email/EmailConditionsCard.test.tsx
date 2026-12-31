// @vitest-environment jsdom
import type { Node } from '@xyflow/react'
import { cleanup, fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderWithProviders } from '@/test-utils/renderWithProviders'
import EmailConditionsCard from './EmailConditionsCard'

const { setNodes } = vi.hoisted(() => ({ setNodes: vi.fn() }))
vi.mock('@xyflow/react', async (original) => ({
  ...(await original<typeof import('@xyflow/react')>()),
  useReactFlow: () => ({ setNodes }),
}))

const mailNode = (data: Record<string, unknown>): Node => ({
  data: { toolType: 'gmail', ...data },
  id: 'm',
  position: { x: 0, y: 0 },
})
const junkSwitch = () =>
  screen.getByLabelText<HTMLInputElement>('Skip junk emails')

describe('EmailConditionsCard: Skip junk emails', () => {
  beforeEach(() => setNodes.mockReset())
  afterEach(cleanup)

  it('is off for a step saved before the switch existed, and turns on', () => {
    const node = mailNode({})
    renderWithProviders(<EmailConditionsCard node={node} />)
    expect(junkSwitch().checked).toBe(false)

    fireEvent.click(junkSwitch())
    const [next] = setNodes.mock.calls[0][0]([node]) as Node[]
    expect(next.data.skipJunkEmails).toBe(true)
  })

  it('is on when the step has it on', () => {
    renderWithProviders(
      <EmailConditionsCard node={mailNode({ skipJunkEmails: true })} />,
    )
    expect(junkSwitch().checked).toBe(true)
  })
})
