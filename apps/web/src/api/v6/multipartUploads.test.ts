// @vitest-environment jsdom
//
// Phase 2 file uploads through the REAL axiosV6 instance (only the network adapter is replaced): the instance default is
// application/json, and axios turns a FormData body into JSON unless the call names multipart/form-data. The API then answers
// "Send a multipart form" (found on nonprod: Staff console > Agent Builder setup > Import files).
import type { InternalAxiosRequestConfig } from 'axios'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { axiosV6 } from '@/api/axios'
import { agentBuilderApi } from './agentBuilder'
import { importAgentBuilderFtl } from './staff'

let sent: InternalAxiosRequestConfig | null = null
const original = axiosV6.defaults.adapter

beforeEach(() => {
  sent = null
  axiosV6.defaults.adapter = async (config) => {
    sent = config
    return {
      config,
      data: {
        files: [],
        installed: [],
        issues: [],
        published: false,
        resources: {},
        skipped: [],
      },
      headers: {},
      status: 200,
      statusText: 'OK',
    }
  }
})
afterEach(() => {
  axiosV6.defaults.adapter = original
})

const contentType = () => String(sent?.headers?.get?.('Content-Type') ?? '')

describe('multipart uploads keep their FormData body', () => {
  it('Staff console: the FTL import is sent as multipart/form-data with the FormData as the body', async () => {
    const form = new FormData()
    form.append('price_book', new File(['x'], 'price.xlsx'))
    form.append('embedder', 'configured')
    await importAgentBuilderFtl('tenant-1', form)

    expect(contentType()).toContain('multipart/form-data')
    expect(contentType()).not.toContain('application/json')
    expect(sent?.data).toBeInstanceOf(FormData)
    expect((sent?.data as FormData).get('embedder')).toBe('configured')
    expect(sent?.url).toContain('/tenants/tenant-1/agent-builder/ftl-import')
  })

  it('editor Test run: the sample files are sent as multipart/form-data', async () => {
    await agentBuilderApi.uploadTestFiles([new File(['x'], 'rfq.eml')])
    expect(contentType()).toContain('multipart/form-data')
    expect(sent?.data).toBeInstanceOf(FormData)
  })

  it('control: without naming multipart, the real instance would send the FormData as JSON (the bug)', async () => {
    const form = new FormData()
    form.append('a', 'b')
    await axiosV6.post('/anything', form)
    expect(contentType()).toContain('application/json')
    expect(sent?.data).not.toBeInstanceOf(FormData)
  })
})
