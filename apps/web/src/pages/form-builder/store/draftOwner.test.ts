// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import authUserStore from '@/stores/authUserStore'
import { dropOtherAccountDraft, useFormStore } from './formStore'

const signIn = (tenantId: string) =>
  authUserStore.setState({
    session: { email: 'a@example.com', firstName: 'A', id: 'u1', tenantId },
  })

describe('dropOtherAccountDraft', () => {
  beforeEach(() => localStorage.clear())

  it('keeps the draft for the same account and drops it for another', () => {
    signIn('t1')
    dropOtherAccountDraft()
    useFormStore.setState({ name: 'Draft of t1' })

    dropOtherAccountDraft()
    expect(useFormStore.getState().name).toBe('Draft of t1')

    signIn('t2')
    dropOtherAccountDraft()
    expect(useFormStore.getState().name).not.toBe('Draft of t1')
  })
})
