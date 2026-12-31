// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getPromptAgentFormat } from '@/api/v6/promptAgentPrompts'
import { renderWithProviders } from '@/test-utils/renderWithProviders'
import PromptAgentOlderPromptNote from './PromptAgentOlderPromptNote'

vi.mock('@/api/v6/promptAgentPrompts', () => ({
  getPromptAgentFormat: vi.fn(),
}))

const show = (
  step: 'classification' | 'ocr_to_json',
  prompt = ' Read it. ',
) => {
  const onMove = vi.fn()
  renderWithProviders(
    <PromptAgentOlderPromptNote
      model='gpt-test'
      prompt={prompt}
      step={step}
      workflowId='wf-1'
      onMove={onMove}
    />,
  )
  return onMove
}
const button = () =>
  screen.queryByRole<HTMLButtonElement>('button', {
    name: 'Move to own prompt',
  })

describe('PromptAgentOlderPromptNote', () => {
  beforeEach(() => {
    vi.mocked(getPromptAgentFormat).mockReset()
  })
  afterEach(cleanup)

  it('moves the prompt with its model and answer format', async () => {
    const format = { fields: [], kind: 'text' as const }
    vi.mocked(getPromptAgentFormat).mockResolvedValue(format)
    const onMove = show('ocr_to_json')

    await act(async () => {
      fireEvent.click(button()!)
    })
    expect(onMove).toHaveBeenCalledWith({
      format,
      model: 'gpt-test',
      prompt: 'Read it.',
    })
  })

  it('leaves the step as it is when the format cannot be worked out', async () => {
    vi.mocked(getPromptAgentFormat).mockRejectedValue(new Error('down'))
    const onMove = show('ocr_to_json')

    await act(async () => {
      fireEvent.click(button()!)
    })
    expect(onMove).not.toHaveBeenCalled()
  })

  it('cannot move an empty prompt', () => {
    show('ocr_to_json', ' ')
    expect(button()!.disabled).toBe(true)
  })

  it('does not offer to move a classification', () => {
    show('classification')
    expect(button()).toBeNull()
    expect(screen.getByText(/use the Classification step/)).toBeTruthy()
  })
})
