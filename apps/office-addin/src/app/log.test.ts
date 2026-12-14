import { cleanDetail, logIssue, logStep } from './log'

describe('console logging', () => {
  afterEach(() => vi.restoreAllMocks())

  it('starts every line with [EZOFIS] and the area', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    logStep('Sign-in', 'Step 1 of 3: Microsoft gave your account')
    logIssue('Save', 'Could not save a.pdf', new Error('Disk full'))
    expect(info).toHaveBeenCalledWith('[EZOFIS] Sign-in: Step 1 of 3: Microsoft gave your account')
    expect(warn).toHaveBeenCalledWith('[EZOFIS] Save: Could not save a.pdf', { error: 'Error', message: 'Disk full' })
  })

  it('never writes tokens or passwords, and cuts long text', () => {
    expect(cleanDetail({ accessToken: 'a.b.c', idToken: 'x', password: 'p', nested: { Authorization: 'Bearer y' }, status: 400 })).toEqual({
      accessToken: '(hidden)',
      idToken: '(hidden)',
      password: '(hidden)',
      nested: { Authorization: '(hidden)' },
      status: 400,
    })
    expect(String(cleanDetail('x'.repeat(1000))).length).toBeLessThan(310)
  })

  it('never breaks the add-in, even if the console does', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {
      throw new Error('console gone')
    })
    expect(() => logIssue('Find', 'Search failed')).not.toThrow()
  })
})
