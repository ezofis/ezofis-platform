import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as fx from '@/pages/settings/components/mcp/__fixtures__/mcpFixtures'

const http = vi.hoisted(() => ({
  delete: vi.fn(),
  get: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
}))
vi.mock('../axios', () => ({ axiosV6: http }))

import {
  MCP_TOOLSETS,
  mcpApi,
  McpError,
  normalizeMcpActivity,
  normalizeMcpOrgKeys,
  normalizeMcpSettings,
  normalizeMyMcpKeys,
  toMcpError,
} from './mcp'

beforeEach(() => vi.clearAllMocks())

describe('normalizers', () => {
  it('reads settings; missing toolsets means all, unknown ones are dropped', () => {
    const off = normalizeMcpSettings(fx.settingsOff)
    expect(off.enabled).toBe(false)
    expect(off.toolsetsAllowed).toEqual([...MCP_TOOLSETS])
    expect(off.roles.map((r) => r.allowed)).toEqual([false, false, false])

    const on = normalizeMcpSettings(fx.settingsOn)
    expect(on).toMatchObject({
      acknowledgedBy: 'Jordan Lee',
      enabled: true,
      readOnlyKeys: true,
      toolsetsAllowed: ['account', 'agents', 'documents'],
    })
    expect(on.roles.find((r) => r.allowed)?.id).toBe('r-dev')
  })

  it('reads organization keys and activity', () => {
    const keys = normalizeMcpOrgKeys(fx.orgKeys)
    expect(keys).toHaveLength(2)
    expect(keys[0]).toMatchObject({
      client: 'claude-code',
      hint: 'ezm_…a1b2',
      ownerEmail: 'jordan.lee@example.com',
      scope: 'mcp-read',
    })
    expect(keys[1].scope).toBe('mcp')
    expect(normalizeMcpActivity(fx.activity)[1]).toMatchObject({
      status: 403,
      tool: 'doc_delete_permanently',
      user: 'sam.kim@example.com',
    })
  })

  it('keeps only MCP keys from the playground key list', () => {
    const mine = normalizeMyMcpKeys(fx.playgroundKeys)
    expect(mine.map((k) => k.id)).toEqual(['k1', 'k3'])
    expect(mine[1].isExpired).toBe(true)
  })
})

describe('toMcpError', () => {
  it('maps the server codes, then the status', () => {
    expect(
      toMcpError({
        response: { data: { error: 'mcp_disabled' }, status: 403 },
      }).code,
    ).toBe('mcp_disabled')
    expect(
      toMcpError({
        response: { data: { error: 'read_only_key' }, status: 403 },
      }).code,
    ).toBe('read_only_key')
    const forbidden = toMcpError({ response: { status: 403 } })
    expect(forbidden.code).toBe('forbidden')
    const invalid = toMcpError({
      response: { data: { error: 'Name is required.' }, status: 400 },
    })
    expect(invalid.code).toBe('invalid')
    expect(invalid.serverMessage).toBe('Name is required.')
    expect(toMcpError(new Error('x')).code).toBe('unknown')
  })
})

describe('mcpApi', () => {
  it('calls the routes of section 9.5', async () => {
    http.get.mockResolvedValue({ data: fx.settingsOff })
    await mcpApi.getSettings()
    expect(http.get).toHaveBeenCalledWith('/mcp/settings')

    http.put.mockResolvedValue({ data: fx.settingsOn })
    const body = {
      acknowledge_notice: true,
      enabled: true,
      read_only_keys: false,
      roles: ['r-dev'],
      toolsets_allowed: ['account' as const],
    }
    await mcpApi.updateSettings(body)
    expect(http.put).toHaveBeenCalledWith('/mcp/settings', body)

    await mcpApi.revokeOrgKey('k 1')
    expect(http.delete).toHaveBeenCalledWith('/mcp/keys/k%201')
    await mcpApi.revokeAllOrgKeys()
    expect(http.post).toHaveBeenCalledWith('/mcp/keys/revoke-all')

    http.get.mockResolvedValue({ data: fx.activity })
    await mcpApi.activity(100)
    expect(http.get).toHaveBeenCalledWith('/mcp/activity', {
      params: { limit: 100 },
    })
  })

  it('creates an own key with an MCP scope and returns the secret only', async () => {
    http.post.mockResolvedValue({ data: fx.createdKey })
    const out = await mcpApi.createMyKey({
      daysValid: 30,
      name: 'Laptop',
      scope: 'mcp-read',
    })
    expect(http.post).toHaveBeenCalledWith('/playground/keys', {
      daysValid: 30,
      name: 'Laptop',
      scope: 'mcp-read',
    })
    expect(out).toEqual({ apiKey: fx.createdKey.apiKey })
  })

  it('turns a failed call into an McpError', async () => {
    http.post.mockRejectedValue({
      response: { data: { error: 'mcp_not_allowed' }, status: 403 },
    })
    await expect(
      mcpApi.createMyKey({ daysValid: 30, name: 'x', scope: 'mcp' }),
    ).rejects.toMatchObject({ code: 'mcp_not_allowed' })
    await expect(
      mcpApi.createMyKey({ daysValid: 30, name: 'x', scope: 'mcp' }),
    ).rejects.toBeInstanceOf(McpError)
  })
})
