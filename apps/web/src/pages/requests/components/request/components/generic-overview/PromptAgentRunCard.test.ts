// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import authUserStore from '@/stores/authUserStore'
import { canRunPromptAgentAgain } from './PromptAgentRunCard'

const runs = (status: string) => ({ p: { run: { status } } }) as any
const request = { activityId: 'p', workflowId: 'w', workflowInstanceId: 'i' }
const signInAs = (role: string) =>
  authUserStore.setState({ session: { role } as any })

describe('canRunPromptAgentAgain', () => {
  beforeEach(() => signInAs('Admin'))

  it('is offered while the request waits on a finished step', () => {
    expect(canRunPromptAgentAgain('p', request, runs('failed'))).toBe(true)
    expect(canRunPromptAgentAgain('p', request, runs('succeeded'))).toBe(true)
  })

  it('is not offered while it runs, after the request moved on, or to other users', () => {
    expect(canRunPromptAgentAgain('p', request, runs('running'))).toBe(false)
    expect(
      canRunPromptAgentAgain(
        'p',
        { ...request, activityId: 'q' },
        runs('failed'),
      ),
    ).toBe(false)
    signInAs('User')
    expect(canRunPromptAgentAgain('p', request, runs('failed'))).toBe(false)
  })
})
