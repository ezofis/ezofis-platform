import { getHost, hostName, loggedFrom, setHost, storageKey } from './host'

describe('host', () => {
  afterEach(() => setHost('outlook'))

  it('is Outlook until an entry page says otherwise, with the original Outlook keys', () => {
    expect(getHost()).toBe('outlook')
    expect(storageKey('session')).toBe('ezofis.outlook.session')
    expect(storageKey('savedEmails')).toBe('ezofis.outlook.savedEmails')
    expect(loggedFrom()).toBe('OUTLOOK')
    expect(hostName()).toBe('Outlook')
  })

  it('gives Word its own keys and login history entry', () => {
    setHost('word')
    expect(getHost()).toBe('word')
    expect(storageKey('session')).toBe('ezofis.word.session')
    expect(storageKey('findRepository.t1')).toBe('ezofis.word.findRepository.t1')
    expect(loggedFrom()).toBe('WORD')
    expect(hostName()).toBe('Word')
  })

  it('never gives the two add-ins the same key', () => {
    expect(storageKey('session', 'word')).not.toBe(storageKey('session', 'outlook'))
  })
})
