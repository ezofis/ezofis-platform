import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderWithProviders } from '@/test-utils/renderWithProviders'

const http = vi.hoisted(() => vi.fn())

vi.mock('@/components/base/icon/Icon', () => ({ default: () => null }))
vi.mock('@/api/axios', () => ({ axiosV6: http }))

import SeeHowItWorks from './SeeHowItWorks'

const contract = (name: string) =>
  JSON.parse(
    readFileSync(
      resolve(
        process.cwd(),
        '../../contracts/agent-builder/fixtures/evaluation',
        name,
      ),
      'utf8',
    ),
  )

// Built at runtime from the contract fixture: a published run, as an admin sees it or not.
const answer = (target: 'draft' | 'published', admin: boolean) => {
  const body = contract('try.response.json')
  body.try.ran = {
    ...body.try.ran,
    label:
      target === 'published'
        ? 'Running the published version (3), live.'
        : body.try.ran.label,
    target,
  }
  if (!admin) delete body.try.admin
  return { data: body }
}
const refusal = (error: string, detail: string) =>
  Object.assign(new Error(error), { response: { data: { detail, error } } })

const onOpen = vi.fn()
const renderPanel = (
  props: { canRun?: boolean; hasPublished?: boolean } = {},
) =>
  renderWithProviders(
    <SeeHowItWorks
      canRun={props.canRun ?? true}
      hasPublished={props.hasPublished ?? true}
      slug='purchase triage'
      onOpenTryIt={onOpen}
    />,
  )
const ask = (text: string) => {
  fireEvent.change(screen.getByLabelText('What to give the agent'), {
    target: { value: text },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Run' }))
}
const posts = () =>
  http.mock.calls.map((c) => c[0]).filter((c) => c.method === 'POST')

beforeEach(() => {
  http.mockReset()
  onOpen.mockReset()
})
afterEach(cleanup)

describe('SeeHowItWorks', () => {
  it('runs the published version and shows the server label and check count', async () => {
    http.mockImplementation(async (req: { method: string }) =>
      req.method === 'POST'
        ? answer('published', false)
        : { data: { ended: true } },
    )
    renderPanel()
    ask('  Approve 3 chairs for 450 EUR  ')
    expect(
      await screen.findByText('Running the published version (3), live.'),
    ).toBeTruthy()
    expect(screen.getByText('The agent answered: approve.')).toBeTruthy()
    expect(screen.getByText('1 of 1 checks passed.')).toBeTruthy()
    expect(posts()[0]).toMatchObject({
      data: { message: 'Approve 3 chairs for 450 EUR', target: 'published' },
      url: '/agent-builder/agents/purchase%20triage/draft/try',
    })
    // The try session is ended at once; cost lines are for admins only.
    await waitFor(() =>
      expect(http.mock.calls.some((c) => c[0].method === 'DELETE')).toBe(true),
    )
    expect(screen.queryByTestId('agent-see-how-admin')).toBeNull()
  })

  it('runs the draft when there is no published version', async () => {
    http.mockResolvedValue(answer('draft', false))
    renderPanel({ hasPublished: false })
    ask('Hello')
    expect(
      await screen.findByText('Running your draft (version 4), not live yet.'),
    ).toBeTruthy()
    expect(posts()[0].data.target).toBe('draft')
  })

  it('asks for the draft when the server refuses the published version', async () => {
    http.mockImplementation(
      async (req: { data?: { target?: string }; method: string }) => {
        if (req.method !== 'POST') return { data: {} }
        if (req.data?.target === 'published')
          throw refusal('no_published_version', 'Not published yet.')
        return answer('draft', false)
      },
    )
    renderPanel()
    ask('Hello')
    expect(await screen.findByTestId('agent-see-how-label')).toBeTruthy()
    expect(posts().map((p) => p.data.target)).toEqual(['published', 'draft'])
  })

  it('shows admin time and tokens only when the server sends them', async () => {
    http.mockResolvedValue(answer('published', true))
    renderPanel()
    ask('Hello')
    expect(await screen.findByTestId('agent-see-how-admin')).toBeTruthy()
    expect(screen.getByText(/took 4.2 seconds, 1920 tokens/)).toBeTruthy()
  })

  it('says why in plain words when the server refuses', async () => {
    http.mockRejectedValue(
      refusal('too_many_tries', 'Too many tries. Wait a minute.'),
    )
    renderPanel()
    ask('Hello')
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Too many tries. Wait a minute.',
    )
  })

  it('is read-only without the right to run, and links to the full Try it', () => {
    renderPanel({ canRun: false })
    expect(screen.queryByRole('button', { name: 'Run' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Open full Try it/ }))
    expect(onOpen).toHaveBeenCalled()
  })
})
