// @vitest-environment jsdom
import type { Node } from '@xyflow/react'
import { act, cleanup, fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { tuneClassificationCategory } from '@/api/v6/classificationCategories'
import { renderWithProviders } from '@/test-utils/renderWithProviders'
import ClassificationNodeSettings from './ClassificationNodeSettings'

const { state } = vi.hoisted(() => ({ state: { nodes: [] as Node[] } }))
vi.mock('@xyflow/react', async (original) => ({
  ...(await original<typeof import('@xyflow/react')>()),
  useEdges: () => [{ id: 'e', source: 'c', target: 'acc' }],
  useNodes: () => state.nodes,
  useReactFlow: () => ({
    setNodes: (next: (nodes: Node[]) => Node[]) => {
      state.nodes = next(state.nodes)
    },
  }),
}))
vi.mock('./common/ConnectionsRouting', () => ({ default: () => null }))
vi.mock('@/api/v6/classificationCategories', () => ({
  tuneClassificationCategory: vi.fn(),
}))

const at = { position: { x: 0, y: 0 } }
const saved = () => state.nodes[0].data.classification as any
const show = (classification?: object) => {
  state.nodes = [
    { ...at, data: { classification }, id: 'c' },
    { ...at, data: { label: 'Accounts' }, id: 'acc' },
  ]
  renderWithProviders(<ClassificationNodeSettings node={state.nodes[0]} />)
}

describe('ClassificationNodeSettings', () => {
  beforeEach(() => vi.mocked(tuneClassificationCategory).mockReset())
  afterEach(cleanup)

  it('adds a built-in category and saves what is read with it', () => {
    show()
    fireEvent.click(screen.getByRole('button', { name: 'Invoice' }))
    expect(saved()).toEqual({
      categories: [{ id: 'invoice', label: 'Invoice' }],
      readFile: true,
      readForm: true,
    })
  })

  it('removes a category together with its route', () => {
    show({
      categories: [{ id: 'invoice', label: 'Invoice' }],
      routes: [
        { to: 'acc', when: 'invoice' },
        { to: 'acc', when: 'other' },
      ],
    })
    fireEvent.click(screen.getByLabelText('Remove Invoice'))
    expect(saved().categories).toEqual([])
    expect(saved().routes).toEqual([{ to: 'acc', when: 'other' }])
  })

  it('creates an own category and stores the prepared question', async () => {
    vi.mocked(tuneClassificationCategory).mockResolvedValue({
      excludes: [],
      question: 'Is this a lease?',
      threshold: 0.6,
    })
    show()
    fireEvent.click(screen.getByRole('button', { name: 'New category' }))
    fireEvent.change(screen.getByLabelText('Category name'), {
      target: { value: 'Lease' },
    })
    fireEvent.change(screen.getByLabelText('What counts as this category'), {
      target: { value: 'A rental agreement.' },
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Create category' }))
    })
    expect(tuneClassificationCategory).toHaveBeenCalledWith(
      'Lease',
      'A rental agreement.',
    )
    expect(saved().categories[0]).toMatchObject({
      label: 'Lease',
      question: 'Is this a lease?',
      status: 'ready',
      threshold: 0.6,
    })
  })

  it('shows a next step for every category, Other and Unsure', () => {
    show({ categories: [{ id: 'invoice', label: 'Invoice' }] })
    for (const name of ['Invoice', 'Other', 'Unsure'])
      expect(
        screen.getAllByLabelText(`Next step for ${name}`).length,
      ).toBeGreaterThan(0)
  })
})
