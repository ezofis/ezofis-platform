import { describe, expect, it } from 'vitest'
import {
  connectorSource,
  sourceConnectorId,
  sourceTableId,
} from '@/pages/workflows/utils/agentMasters'
import {
  apResultPoIsLive,
  apResultPoMasterFormId,
  apResultPoTableId,
} from './workflow.utils'

const CONNECTION = '11111111-2222-3333-4444-555555555555'

const block = (po_master: string) => ({
  type: 'AGENT',
  settings: {
    agentNode: { apResult: { enabled: true }, recordSources: { po_master } },
  },
})

describe('AP Invoice step reading QuickBooks', () => {
  it('saves and reads the connection', () => {
    expect(connectorSource(CONNECTION)).toBe(`connector:${CONNECTION}`)
    expect(sourceConnectorId(connectorSource(CONNECTION))).toBe(CONNECTION)
    expect(sourceTableId(connectorSource(CONNECTION))).toBeNull()
  })

  it('is never treated as a master form or a table', () => {
    const live = block(connectorSource(CONNECTION))
    expect(apResultPoIsLive(live)).toBe(true)
    expect(apResultPoMasterFormId(live)).toBe('')
    expect(apResultPoTableId(live)).toBeNull()
    expect(apResultPoIsLive(block('table:abc'))).toBe(false)
  })
})
