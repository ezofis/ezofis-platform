import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getReportAiReport } from '@/api/v6/reportAgent'
import { getReportBuilderReportById } from '@/api/v6/reportBuilder'
import { getAnyReportById } from './useReportBuilderApi'

vi.mock('@/api/v6/reportAgent', () => ({
  deleteReportAiReport: vi.fn(),
  isLegacyReportSpec: vi.fn(),
  listReportAiReports: vi.fn(),
  runReportAiReport: vi.fn(),
  saveReportAiReport: vi.fn(),
  updateReportAiHighlights: vi.fn(),
  getReportAiReport: vi.fn(),
}))

vi.mock('@/api/v6/reportBuilder', () => ({
  createReportBuilderReport: vi.fn(),
  deleteReportBuilderReport: vi.fn(),
  listReportBuilderReports: vi.fn(),
  previewReportBuilderReport: vi.fn(),
  publishReportBuilderReport: vi.fn(),
  updateReportBuilderReport: vi.fn(),
  getReportBuilderReportById: vi.fn(),
  getReportBuilderReportData: vi.fn(),
}))

vi.mock('../utils/agentReport', () => ({
  agentRunToReportRunResult: vi.fn(),
  aiListItemToReport: vi.fn(),
  runResultFieldSettings: vi.fn(),
  aiRecordToReport: (record: { id: string }) => ({
    id: record.id,
    isAiReport: true,
  }),
}))

const ai = vi.mocked(getReportAiReport)
const manual = vi.mocked(getReportBuilderReportById)
const notFound = { data: null, error: '', notFound: true }

beforeEach(() => {
  ai.mockReset()
  manual.mockReset()
})

describe('getAnyReportById', () => {
  it('asks only Report Agent v2 for a known AI report', async () => {
    ai.mockResolvedValue({ data: { id: 'ai-1' }, error: '' } as never)
    const result = await getAnyReportById('ai-1', true)
    expect(result.data).toMatchObject({ id: 'ai-1', isAiReport: true })
    expect(manual).not.toHaveBeenCalled()
  })

  it('asks only /report-builder for a known manual report', async () => {
    manual.mockResolvedValue({ data: { id: 'm-1' }, error: '' } as never)
    const result = await getAnyReportById('m-1', false)
    expect(result.data).toMatchObject({ id: 'm-1' })
    expect(ai).not.toHaveBeenCalled()
  })

  it('tries /report-builder, then Report Agent v2, when the kind is unknown', async () => {
    manual.mockResolvedValue(notFound as never)
    ai.mockResolvedValue({ data: { id: 'ai-2' }, error: '' } as never)
    const result = await getAnyReportById('ai-2')
    expect(result.data).toMatchObject({ id: 'ai-2' })
    expect(manual).toHaveBeenCalledOnce()
    expect(ai).toHaveBeenCalledOnce()
  })

  it('falls back to /report-builder when an AI hint was wrong', async () => {
    ai.mockResolvedValue(notFound as never)
    manual.mockResolvedValue({ data: { id: 'm-2' }, error: '' } as never)
    const result = await getAnyReportById('m-2', true)
    expect(result.data).toMatchObject({ id: 'm-2' })
  })

  it('reports nothing found, without an error, when neither store has it', async () => {
    ai.mockResolvedValue(notFound as never)
    manual.mockResolvedValue(notFound as never)
    expect(await getAnyReportById('gone', true)).toEqual({
      data: null,
      error: '',
    })
    expect(await getAnyReportById('gone')).toEqual({ data: null, error: '' })
  })
})
