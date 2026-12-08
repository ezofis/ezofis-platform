// @vitest-environment jsdom
import { i18n } from '@lingui/core'
import { I18nProvider } from '@lingui/react'
import { MantineProvider } from '@mantine/core'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { chatFormsApi } from '@/api/v6/chatForms'
import ConversationalFill from './ConversationalFill'

vi.mock('@/api/v6/chatForms', () => ({
  chatFormsApi: {
    read: vi.fn(),
    start: vi.fn(),
    turn: vi.fn(),
    uploadFiles: vi.fn(),
  },
}))
vi.mock('@/components/common/AiBrandIcon', () => ({ default: () => null }))

i18n.loadAndActivate({ locale: 'en', messages: {} })

window.matchMedia ??= () =>
  ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }) as unknown as MediaQueryList

afterEach(cleanup)

const draw = (onFieldChange = vi.fn()) => {
  render(
    <I18nProvider i18n={i18n}>
      <MantineProvider>
        <ConversationalFill
          formModel={{}}
          panels={[{ fields: [{ id: 'title', type: 'SHORT_TEXT' }] }]}
          workflowId='w1'
          onAttach={vi.fn()}
          onFieldChange={onFieldChange}
        >
          <div data-field-id='title'>the form</div>
        </ConversationalFill>
      </MantineProvider>
    </I18nProvider>,
  )
  return onFieldChange
}

const say = (text: string) => {
  const box = screen.getByRole('textbox')
  fireEvent.change(box, { target: { value: text } })
  fireEvent.keyDown(box, { key: 'Enter' })
}

describe('ConversationalFill', () => {
  it('fills the form from the answer and marks the filled field', async () => {
    vi.mocked(chatFormsApi.start).mockResolvedValue({
      checks: [],
      conversation: 'c1',
      follow_ups_left: 3,
      matches: [],
      missing: [],
      notes: [],
      reply: 'Done.',
      status: 'done',
      values: { title: 'Laptop' },
    })
    const onFieldChange = draw()
    say('I need a laptop')

    await waitFor(() => expect(screen.getByText('Done.')).toBeTruthy())
    expect(onFieldChange).toHaveBeenCalledWith('title', 'Laptop')
    expect(screen.getByText('the form').className).toContain('ring-1')
  })

  it("shows the server's reason and keeps the message when it fails", async () => {
    vi.mocked(chatFormsApi.start).mockRejectedValue({
      response: { data: { message: 'No assistant.' } },
    })
    draw()
    say('hello')

    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toBe('No assistant.'),
    )
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe(
      'hello',
    )
  })
})
