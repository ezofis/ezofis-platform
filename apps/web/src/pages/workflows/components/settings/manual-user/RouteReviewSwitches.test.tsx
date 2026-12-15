// @vitest-environment jsdom
import type { Edge, Node } from '@xyflow/react'
import { cleanup, fireEvent, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderWithProviders } from '@/test-utils/renderWithProviders'
import RouteReviewSwitches from './RouteReviewSwitches'

const flow = vi.hoisted(() => ({
  edges: [] as Edge[],
  nodes: [] as Node[],
  setNodes: vi.fn(),
}))

vi.mock('@xyflow/react', () => ({
  useEdges: () => flow.edges,
  useNodes: () => flow.nodes,
  useReactFlow: () => ({ setNodes: flow.setNodes }),
}))
vi.mock('@/api/axios', () => ({ axiosV6: {} }))
vi.mock('@iconify/react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@iconify/react')>()),
  Icon: () => <span />,
}))

afterEach(() => {
  cleanup()
  flow.setNodes.mockReset()
})

const node = (id: string, label: string, data: object = {}) => ({
  data: { label, toolType: 'MANUAL_USER', ...data },
  id,
  position: { x: 0, y: 0 },
})
const edge = (id: string, source: string, target: string, action: string) => ({
  data: { action },
  id,
  source,
  target,
})

const setUp = (data: object = {}, buttonId = 'stop') => {
  const me = node('me', 'Needs Review', data)
  flow.nodes = [
    me,
    node('mgr', 'Manager Approval'),
    node('a', 'A'),
    node('b', 'B'),
  ]
  flow.edges = [
    edge('in-ok', 'mgr', 'me', 'Approve'),
    edge('send', 'me', 'a', 'Send'),
    edge('stop', 'me', 'b', 'Stop'),
  ]
  renderWithProviders(<RouteReviewSwitches buttonId={buttonId} node={me} />)
}

/** The node data the last change saves. */
const savedData = () => flow.setNodes.mock.lastCall?.[0](flow.nodes)[0].data

describe('RouteReviewSwitches', () => {
  const inRoute = () =>
    within(screen.getByTestId('route-review-in-ok')).getByRole(
      'switch',
    ) as HTMLInputElement

  it('has one switch per route into the step, on by default', () => {
    setUp()
    expect(screen.getAllByRole('switch')).toHaveLength(1)
    expect(inRoute().checked).toBe(true)
  })

  it('saves a button switched off for that route', () => {
    setUp()
    fireEvent.click(inRoute())
    expect(savedData().routeButtonRules).toEqual([
      { hiddenButtonIds: ['stop'], routeId: 'in-ok' },
    ])
  })

  it('does not let the last button be switched off', () => {
    setUp(
      {
        routeButtonRules: [{ hiddenButtonIds: ['stop'], routeId: 'in-ok' }],
      },
      'send',
    )
    fireEvent.click(inRoute())
    expect(flow.setNodes).not.toHaveBeenCalled()
  })
})
