import type { AxiosRequestConfig } from 'axios'
import authUserStore from '@/stores/authUserStore'
import { axiosV6 } from '../axios'
import { getV6ApiErrorMessage } from './auth'

/**
 * PDF template library (Settings › PDF Templates, Document Generator block):
 * GET / POST /pdf-templates, GET / PUT / DELETE /pdf-templates/{id}.
 */

export interface PdfTemplate extends PdfTemplateSummary {
  templateJson: string
}

export interface PdfTemplateInput {
  name: string
  templateJson: string
  description?: string
}

export interface PdfTemplateSummary {
  createdAt: string
  createdBy: string
  description: string
  elementCount: number
  id: string
  modifiedAt: string
  modifiedBy: string
  name: string
  pageCount: number
}

type PdfTemplateRecord = Partial<{
  createdAtUtc: string
  createdBy: null | string
  description: null | string
  elementCount: number
  id: string
  modifiedAtUtc: string
  modifiedBy: null | string
  name: string
  pageCount: number
  templateJson: string
}>

export const PDF_TEMPLATES_KEY = ['pdf-templates']

const BASE_URL = '/pdf-templates'

const tenantHeaders = () => {
  const store = authUserStore.getState()
  const tenantId =
    store.session?.tenantId ||
    (store.identity as null | { tenantId?: string })?.tenantId ||
    ''
  return tenantId ? { 'X-Tenant-Id': tenantId } : undefined
}

const fromRecord = (r: PdfTemplateRecord): PdfTemplate => ({
  createdAt: String(r.createdAtUtc || ''),
  createdBy: String(r.createdBy || ''),
  description: String(r.description || ''),
  elementCount: Number(r.elementCount) || 0,
  id: String(r.id || ''),
  modifiedAt: String(r.modifiedAtUtc || ''),
  modifiedBy: String(r.modifiedBy || ''),
  name: String(r.name || ''),
  pageCount: Number(r.pageCount) || 1,
  templateJson: String(r.templateJson || ''),
})

const request = async <T>(
  config: AxiosRequestConfig,
  fallback: string,
): Promise<T> => {
  try {
    const { data } = await axiosV6({
      ...config,
      headers: tenantHeaders(),
      skipCancellation: true,
    })
    return data as T
  } catch (error) {
    const data = (error as { response?: { data?: unknown } })?.response?.data
    throw new Error(getV6ApiErrorMessage(data, fallback))
  }
}

export const listPdfTemplates = async (): Promise<PdfTemplateSummary[]> => {
  const data = await request<unknown>(
    { method: 'GET', url: BASE_URL },
    'Could not load the PDF templates.',
  )
  const list = Array.isArray(data) ? (data as PdfTemplateRecord[]) : []
  return list.map((r) => {
    const { templateJson: _json, ...summary } = fromRecord(r)
    return summary
  })
}

export const getPdfTemplate = async (id: string) =>
  fromRecord(
    await request<PdfTemplateRecord>(
      { method: 'GET', url: `${BASE_URL}/${id}` },
      'Could not open the PDF template.',
    ),
  )

export const createPdfTemplate = async (input: PdfTemplateInput) =>
  fromRecord(
    await request<PdfTemplateRecord>(
      { data: input, method: 'POST', url: BASE_URL },
      'Could not save the PDF template.',
    ),
  )

export const updatePdfTemplate = async (id: string, input: PdfTemplateInput) =>
  fromRecord(
    await request<PdfTemplateRecord>(
      { data: input, method: 'PUT', url: `${BASE_URL}/${id}` },
      'Could not save the PDF template.',
    ),
  )

export const deletePdfTemplate = async (id: string) => {
  await request<unknown>(
    { method: 'DELETE', url: `${BASE_URL}/${id}` },
    'Could not delete the PDF template.',
  )
}
