import type {
  AgentToolDef,
  FormulaInput,
  HttpResultField,
  HttpTool,
} from '@/api/v6/agentTools'

/**
 * Pure helpers of the web-service and agent tool editors (Phase 4, P4-6 b and c): defaults, the checks the server also makes
 * (so most mistakes show before saving), and the plain sentences for the list. The server stays the judge: it also checks the
 * saved secret, the other agent, cycles and DNS-level rules.
 */

export const TOOL_NAME_RE = /^[a-z][a-z0-9_]{1,39}$/
const IDENT_RE = /^[a-z][a-z0-9_]{0,30}$/
const PLACEHOLDER = /\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g
const FORBIDDEN_HEADERS = new Set([
  'authorization',
  'connection',
  'content-length',
  'cookie',
  'forwarded',
  'host',
  'proxy-authorization',
  'transfer-encoding',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'x-real-ip',
])
const DENY_SUFFIXES = [
  '.cluster.local',
  '.corp',
  '.home',
  '.internal',
  '.intranet',
  '.lan',
  '.local',
  '.localhost',
  '.svc',
]

export const HTTP_LIMITS = { hosts: 10, inputs: 12, result: 12 }

export const emptyHttpTool = (): HttpTool => ({
  allowed_hosts: [],
  auth: null,
  description: '',
  inputs: [],
  method: 'GET',
  name: '',
  result: [{ name: 'value', path: '', type: 'string' }],
  url: 'https://',
})

export const emptyAgentTool = (): AgentToolDef => ({
  agent: '',
  description: '',
  input_map: null,
  inputs: [],
  max_calls: 3,
  max_depth: 2,
  name: '',
  pass_documents: false,
  return_fields: null,
})

export const newToolInput = (tool: {
  inputs: FormulaInput[]
}): FormulaInput => {
  let n = tool.inputs.length + 1
  while (tool.inputs.some((i) => i.name === `value_${n}`)) n++
  return { name: `value_${n}`, required: true, type: 'string' }
}

export const newResultField = (tool: HttpTool): HttpResultField => {
  let n = tool.result.length + 1
  while (tool.result.some((r) => r.name === `value_${n}`)) n++
  return { name: `value_${n}`, path: '', type: 'string' }
}

/** Why a host cannot be on an allow-list (same rules as the server), or null. */
export const hostProblem = (raw: string): null | string => {
  const h = raw.trim().toLowerCase().replace(/\.$/, '')
  if (!h) return 'The host is empty.'
  const bare = h.startsWith('*.') ? h.slice(2) : h
  if (h.includes('*') && !h.startsWith('*.'))
    return 'A wildcard is only allowed at the start, as *.example.org.'
  if (h.startsWith('*.') && !bare.includes('.'))
    return 'A wildcard needs a full domain after *. (for example *.example.org).'
  if (/[:/@?#[\]{} \\]/.test(bare))
    return 'Give only the host name: no https://, port, path or user name.'
  const labels = bare.split('.')
  if (labels.length < 2)
    return 'The host must be a full domain name such as api.example.org.'
  if (!labels.every((l) => /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(l)))
    return 'The host may only contain letters, digits, - and .'
  if (
    /^\d+$/.test(labels[labels.length - 1]) ||
    labels.every((l) => /^(\d+|0x[0-9a-f]+)$/.test(l))
  )
    return 'An IP address is not allowed; use the service domain name.'
  if (
    ['localhost', 'metadata', 'metadata.google.internal'].includes(bare) ||
    DENY_SUFFIXES.some((x) => bare.endsWith(x))
  )
    return 'Internal and local names are not allowed.'
  return null
}

export const hostOfUrl = (url: string): null | string => {
  const m = /^https?:\/\/([^/?#]*)/i.exec(url.trim())
  if (!m) return null
  const authority = m[1]
  return authority.replace(/:\d+$/, '').toLowerCase()
}

export const hostAllowed = (host: string, allowed: string[]): boolean =>
  allowed.some((a) => {
    const x = a.trim().toLowerCase()
    return x.startsWith('*.')
      ? host.endsWith(x.slice(1)) && host !== x.slice(2)
      : host === x
  })

const placeholdersIn = (text: string): string[] =>
  [...text.matchAll(PLACEHOLDER)].map((m) => m[1])

/** One text per line -> the list (blank lines dropped). */
export const linesOf = (text: string): string[] =>
  text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)

export const headersToText = (h: Record<string, string> | undefined): string =>
  Object.entries(h ?? {})
    .map(([k, v]) => `${k}: ${v}`)
    .join('\n')

export const textToHeaders = (text: string): Record<string, string> => {
  const out: Record<string, string> = {}
  for (const line of linesOf(text)) {
    const i = line.indexOf(':')
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim()
  }
  return out
}

export const mapToText = (
  m: null | Record<string, string> | undefined,
): string =>
  Object.entries(m ?? {})
    .map(([k, v]) => `${k} = ${v}`)
    .join('\n')

export const textToMap = (text: string): null | Record<string, string> => {
  const out: Record<string, string> = {}
  for (const line of linesOf(text)) {
    const i = line.indexOf('=')
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim()
  }
  return Object.keys(out).length ? out : null
}

const inputProblems = (inputs: FormulaInput[]): string[] => {
  const out: string[] = []
  const names = inputs.map((i) => i.name)
  inputs.forEach((i) => {
    if (!IDENT_RE.test(i.name))
      out.push(
        `Input name "${i.name}": lowercase letters, digits and _, starting with a letter.`,
      )
    if (i.required === false && (i.default === undefined || i.default === ''))
      out.push(`Input "${i.name}" is optional, so it needs a default value.`)
  })
  if (new Set(names).size !== names.length)
    out.push('Input names must all be different.')
  return out
}

/** Mistakes the editor can see before asking the server. */
export const httpProblems = (tool: HttpTool): string[] => {
  const out: string[] = []
  if (!TOOL_NAME_RE.test(tool.name))
    out.push(
      'Tool name: 2 to 40 characters, lowercase letters, digits and _, starting with a letter.',
    )
  if (!tool.description.trim())
    out.push('Say what the tool does, so the agent knows when to use it.')
  out.push(...inputProblems(tool.inputs))
  const names = new Set(tool.inputs.map((i) => i.name))
  if (!/^https?:\/\/[^/?#\s]+/i.test(tool.url))
    out.push('The address must start with https://.')
  else {
    const authority = /^https?:\/\/([^/?#]*)/i.exec(tool.url)?.[1] ?? ''
    if (/[{}]/.test(authority))
      out.push(
        'The host of the address must be written out; only the path and the query may contain {{input}}.',
      )
    if (authority.includes('@'))
      out.push(
        'The address must not contain a user name or password; use a saved secret.',
      )
  }
  if (!tool.allowed_hosts.length)
    out.push(
      'Add at least one allowed host. The tool can only call hosts on this list.',
    )
  if (tool.allowed_hosts.length > HTTP_LIMITS.hosts)
    out.push(`At most ${HTTP_LIMITS.hosts} allowed hosts.`)
  tool.allowed_hosts.forEach((h) => {
    const p = hostProblem(h)
    if (p) out.push(`Allowed host "${h}": ${p}`)
  })
  const host = hostOfUrl(tool.url)
  if (
    host &&
    tool.allowed_hosts.length &&
    !hostAllowed(host, tool.allowed_hosts)
  )
    out.push(
      `The address uses ${host}, which is not on the allowed hosts list.`,
    )
  const used = [
    ...placeholdersIn(tool.url),
    ...Object.values(tool.headers ?? {}).flatMap(placeholdersIn),
    ...placeholdersIn(JSON.stringify(tool.body ?? '')),
  ]
  used
    .filter((u) => !names.has(u))
    .forEach((u) => out.push(`{{${u}}} is not one of the tool's inputs.`))
  Object.keys(tool.headers ?? {}).forEach((k) => {
    if (FORBIDDEN_HEADERS.has(k.toLowerCase()))
      out.push(
        `The header ${k} cannot be set here${k.toLowerCase() === 'authorization' ? '; use the secret setting' : ''}.`,
      )
  })
  if (tool.method === 'GET' && tool.body != null)
    out.push('A GET request has no body.')
  if (tool.auth) {
    if (!tool.auth.secret.connector || !tool.auth.secret.field)
      out.push('Choose the saved secret: the connector and the field.')
    if (tool.auth.type !== 'bearer' && !tool.auth.name?.trim())
      out.push(
        'Give the name of the header or query parameter that carries the secret.',
      )
  }
  if (!tool.result.length) out.push('Add at least one result value.')
  tool.result.forEach((r) => {
    if (!IDENT_RE.test(r.name))
      out.push(`Result name "${r.name}" is not valid.`)
    if (!/^[A-Za-z0-9_$-]+(\.[A-Za-z0-9_$-]+)*$/.test(r.path))
      out.push(
        `Result "${r.name}": give the path in the answer, for example rates.EUR or items.0.id.`,
      )
  })
  if (new Set(tool.result.map((r) => r.name)).size !== tool.result.length)
    out.push('Result names must all be different.')
  return out
}

export const agentProblems = (tool: AgentToolDef): string[] => {
  const out: string[] = []
  if (!TOOL_NAME_RE.test(tool.name))
    out.push(
      'Tool name: 2 to 40 characters, lowercase letters, digits and _, starting with a letter.',
    )
  if (!tool.description.trim())
    out.push('Say when the agent should ask the other agent.')
  if (!tool.agent) out.push('Choose the agent to ask.')
  out.push(...inputProblems(tool.inputs))
  const names = new Set(tool.inputs.map((i) => i.name))
  Object.entries(tool.input_map ?? {}).forEach(([k, v]) =>
    placeholdersIn(v)
      .filter((u) => !names.has(u))
      .forEach((u) =>
        out.push(`${k}: {{${u}}} is not one of the tool's inputs.`),
      ),
  )
  return out
}

/** One plain sentence for the list. */
export const httpSummary = (tool: HttpTool): string => {
  const host = hostOfUrl(tool.url) ?? 'a web service'
  const ins = tool.inputs.map((i) => i.name).join(', ') || 'nothing'
  return `${tool.method} ${host}. Takes ${ins}; gives ${tool.result.map((r) => r.name).join(', ')}.`
}

export const agentSummary = (
  tool: AgentToolDef,
  agentName?: string,
): string => {
  const ins = tool.inputs.map((i) => i.name).join(', ') || 'nothing'
  return `Asks the ${agentName ?? tool.agent} agent. Takes ${ins}.`
}

/** Typed sample values from the tester's text boxes (same rules as the formula tester). */
export { sampleDefaults, sampleInputs, showValue } from './agentToolsModel'
