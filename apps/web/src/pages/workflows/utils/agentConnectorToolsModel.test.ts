import { describe, expect, it } from 'vitest'
import type { HttpTool } from '@/api/v6/agentTools'
import {
  agentProblems,
  emptyAgentTool,
  emptyHttpTool,
  headersToText,
  hostAllowed,
  hostProblem,
  httpProblems,
  httpSummary,
  textToHeaders,
  textToMap,
} from './agentConnectorToolsModel'

const good: HttpTool = {
  allowed_hosts: ['api.rates.example.com'],
  description: 'Get a rate.',
  inputs: [{ name: 'base', required: true, type: 'string' }],
  method: 'GET',
  name: 'exchange_rate',
  result: [{ name: 'rate', path: 'rates.value', type: 'number' }],
  url: 'https://api.rates.example.com/v1/{{base}}',
}

describe('hostProblem', () => {
  it.each([
    '10.0.0.1',
    '127.0.0.1',
    '2130706433',
    '0x7f.0.0.1',
    'localhost',
    'metadata.google.internal',
    'db.internal',
    'printer.local',
    'intranet',
    'api.example.com:443',
    'https://api.example.com',
    'user@api.example.com',
    '*',
    '*.com',
    '',
  ])('refuses %s', (h) => expect(hostProblem(h)).toBeTruthy())
  it('accepts names and wildcard domains', () => {
    expect(hostProblem('api.example.org')).toBeNull()
    expect(hostProblem('*.example.org')).toBeNull()
  })
  it('matches wildcard hosts like the server', () => {
    expect(hostAllowed('a.example.org', ['*.example.org'])).toBe(true)
    expect(hostAllowed('example.org', ['*.example.org'])).toBe(false)
    expect(hostAllowed('evilexample.org', ['*.example.org'])).toBe(false)
  })
})

describe('httpProblems', () => {
  it('has none for a good tool', () => expect(httpProblems(good)).toEqual([]))
  it('refuses a host that is not allowed, placeholders in the host, unknown inputs and secrets in headers', () => {
    expect(
      httpProblems({ ...good, url: 'https://evil.example.net/x' }).join(' '),
    ).toContain('not on the allowed hosts')
    expect(
      httpProblems({ ...good, url: 'https://{{base}}.example.com/x' }).join(
        ' ',
      ),
    ).toContain('written out')
    expect(
      httpProblems({
        ...good,
        url: 'https://api.rates.example.com/{{nope}}',
      }).join(' '),
    ).toContain('{{nope}} is not one of')
    expect(
      httpProblems({ ...good, headers: { Authorization: 'x' } }).join(' '),
    ).toContain('use the secret setting')
    expect(httpProblems({ ...good, allowed_hosts: [] }).join(' ')).toContain(
      'at least one allowed host',
    )
    expect(httpProblems({ ...good, body: { a: 1 } }).join(' ')).toContain(
      'no body',
    )
  })
  it('wants a name for a header secret and a path for each result', () => {
    const auth = {
      secret: { connector: 'c', field: 'f' },
      type: 'header' as const,
    }
    expect(httpProblems({ ...good, auth }).join(' ')).toContain(
      'name of the header',
    )
    expect(
      httpProblems({
        ...good,
        result: [{ name: 'r', path: '', type: 'string' }],
      }).join(' '),
    ).toContain('give the path')
  })
  it('summarises in plain words', () =>
    expect(httpSummary(good)).toBe(
      'GET api.rates.example.com. Takes base; gives rate.',
    ))
})

describe('agentProblems and text helpers', () => {
  it('wants an agent, a name and a description', () => {
    const out = agentProblems(emptyAgentTool()).join(' ')
    expect(out).toContain('Choose the agent to ask')
    expect(out).toContain('Say when the agent should ask')
    expect(emptyHttpTool().url).toBe('https://')
  })
  it('round-trips headers and the input map', () => {
    expect(textToHeaders(headersToText({ 'X-Ref': 'a: b' }))).toEqual({
      'X-Ref': 'a: b',
    })
    expect(textToMap('amount = {{amount}}\n\n note=x ')).toEqual({
      amount: '{{amount}}',
      note: 'x',
    })
    expect(textToMap('')).toBeNull()
  })
})
