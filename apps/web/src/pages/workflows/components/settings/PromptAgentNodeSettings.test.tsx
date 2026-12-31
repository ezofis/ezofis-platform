// @vitest-environment jsdom
import type { Node } from '@xyflow/react'
import { act, cleanup, fireEvent, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  getPromptAgentFormat,
  tryPromptAgent,
} from '@/api/v6/promptAgentPrompts'
import { renderWithProviders } from '@/test-utils/renderWithProviders'
import type { PromptAgentSettings } from '../../utils/promptAgentNode'
import PromptAgentNodeSettings from './PromptAgentNodeSettings'

const { flow } = vi.hoisted(() => ({
  flow: { nodes: [] as Node[], refresh: () => {} },
}))
vi.mock('@xyflow/react', async (original) => ({
  ...(await original<typeof import('@xyflow/react')>()),
  useEdges: () => [],
  useNodes: () => flow.nodes,
  useReactFlow: () => ({
    setNodes: (next: (nodes: Node[]) => Node[]) => {
      flow.nodes = next(flow.nodes)
      flow.refresh()
    },
  }),
}))
vi.mock('./common/ConnectionsRouting', () => ({ default: () => null }))
vi.mock('./PromptAgentPromptCard', () => ({
  default: ({ onMove }: { onMove: (own: object) => void }) => (
    <button
      onClick={() =>
        onMove({ format: { fields: [], kind: 'text' }, prompt: 'Read it.' })
      }
    >
      older prompt card
    </button>
  ),
}))
vi.mock('@/api/v6/promptAgentPrompts', () => ({
  improvePromptAgentPrompt: vi.fn(),
  readPromptAgentPromptFile: vi.fn(),
  tryPromptAgent: vi.fn(),
  getPromptAgentFormat: vi.fn(),
}))

const Screen = () => {
  const [, count] = useState(0)
  flow.refresh = () => count((n) => n + 1)
  return <PromptAgentNodeSettings node={flow.nodes[0]} />
}
const show = (promptAgent?: object) => {
  flow.nodes = [{ data: { promptAgent }, id: 'p', position: { x: 0, y: 0 } }]
  renderWithProviders(<Screen />)
}
const saved = () => flow.nodes[0].data.promptAgent as PromptAgentSettings
const savePrompt = async (prompt: string) => {
  fireEvent.change(screen.getByRole('textbox', { name: 'Prompt' }), {
    target: { value: prompt },
  })
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Save prompt' }))
  })
}

describe('PromptAgentNodeSettings', () => {
  beforeEach(() => {
    vi.mocked(getPromptAgentFormat).mockReset()
  })
  afterEach(cleanup)

  it('saves the prompt and its answer format on the step, then lets the user correct it', async () => {
    vi.mocked(getPromptAgentFormat).mockResolvedValue({
      fields: [{ name: 'supplier', required: false, type: 'text' }],
      kind: 'json',
      source: 'ai',
    })
    show()
    await savePrompt('Read the supplier.')

    expect(saved().prompt).toBe('Read the supplier.')
    expect(saved().format?.fields[0].name).toBe('supplier')

    fireEvent.click(screen.getByLabelText('supplier is required'))
    expect(saved().format?.fields[0].required).toBe(true)
  })

  it('keeps the prompt but not the old format when the format cannot be worked out', async () => {
    vi.mocked(getPromptAgentFormat).mockRejectedValue(new Error('down'))
    show({ format: { fields: [], kind: 'text' }, prompt: 'Old' })
    await savePrompt('New prompt')

    expect(saved().prompt).toBe('New prompt')
    expect(saved().format).toBeUndefined()
    expect(
      screen.getByRole('button', { name: 'Work out the format' }),
    ).toBeTruthy()
  })

  it('tries the step on a sample file, with the chosen model', async () => {
    const format = { fields: [], kind: 'text' as const }
    vi.mocked(tryPromptAgent).mockResolvedValue({
      error: 'Required but empty: supplier',
      json: { supplier: null },
      ms: 1500,
      status: 'FAILED',
      text: null,
    })
    show({ format, prompt: 'Read it.' })
    fireEvent.click(screen.getByText('Stronger'))
    const file = new File(['x'], 'sample.pdf')
    fireEvent.change(screen.getByLabelText('Sample file'), {
      target: { files: [file] },
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Run test' }))
    })

    expect(vi.mocked(tryPromptAgent).mock.calls[0].slice(1)).toEqual([
      { format, model: 'gpt-5.4-mini', prompt: 'Read it.', sample: {} },
      file,
    ])
    expect(screen.getByText('Failure route')).toBeTruthy()
    expect(screen.getByText('Required but empty: supplier')).toBeTruthy()

    // Back to Fast, the default, which is not saved.
    fireEvent.click(screen.getByText('Fast'))
    expect(saved().model).toBeUndefined()
    expect(screen.getByText(/The step changed after this test/)).toBeTruthy()
  })

  it('reads what is chosen, and the test takes typed form fields and email', async () => {
    vi.mocked(tryPromptAgent).mockReset()
    vi.mocked(tryPromptAgent).mockResolvedValue({
      error: null,
      json: null,
      ms: 10,
      status: 'SUCCEEDED',
      text: 'Done.',
    })
    show({ format: { fields: [], kind: 'text' }, prompt: 'Read it.' })
    fireEvent.click(screen.getByText('All attachments'))
    fireEvent.click(screen.getByLabelText('Form fields'))
    fireEvent.click(screen.getByLabelText('Email subject, sender and body'))
    fireEvent.change(screen.getByLabelText('Pages of each file'), {
      target: { value: '2' },
    })
    const reads = { allFiles: true, email: true, form: true, pages: 2 }
    expect(saved().reads).toEqual(reads)

    fireEvent.change(screen.getByLabelText('Sample form fields'), {
      target: { value: 'Amount: 250\nno value' },
    })
    fireEvent.change(screen.getByLabelText('Sample email subject'), {
      target: { value: 'Hello' },
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Run test' }))
    })
    const [, sent, file] = vi.mocked(tryPromptAgent).mock.calls[0]
    expect(file).toBeNull()
    expect(sent.reads).toEqual(reads)
    expect(sent.sample).toEqual({
      email: { body: '', subject: 'Hello' },
      form_fields: [{ label: 'Amount', value: '250' }],
    })
    expect(screen.getByText('Success route')).toBeTruthy()
  })

  it('starts from an example and asks before replacing a prompt', async () => {
    show()
    const box = () =>
      screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Prompt' })
    const pick = async (name: string) => {
      fireEvent.click(screen.getByRole('button', { name: 'Examples' }))
      fireEvent.click(await screen.findByText(name))
    }
    await pick('Invoice fields')
    expect(box().value).toContain('"invoice_number"')

    await pick('Email reply')
    expect(box().value).toContain('"invoice_number"')
    fireEvent.click(await screen.findByRole('button', { name: 'Replace' }))
    expect(box().value).toContain('Write a reply to the email.')
    expect(saved().reads?.email).toBe(true)
  })

  it('leaves an older step on its saved prompt', () => {
    show({ step: 'classification' })
    expect(screen.getByText('older prompt card')).toBeTruthy()
    expect(screen.queryByTestId('prompt-agent-own-prompt')).toBeNull()
    expect(screen.queryByText('Which prompt runs here?')).toBeNull()
  })

  it('moves an older prompt onto the step and keeps its routes', () => {
    const routes = [{ to: 'next', when: 'SUCCEEDED' }]
    show({ routes, step: 'ocr_to_json' })
    fireEvent.click(screen.getByText('older prompt card'))

    expect(saved()).toEqual({
      format: { fields: [], kind: 'text' },
      prompt: 'Read it.',
      routes,
    })
    expect(screen.getByTestId('prompt-agent-own-prompt')).toBeTruthy()
  })
})
