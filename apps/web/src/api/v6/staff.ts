import { axiosV6 } from '../axios'

export type GatewayBox = {
  address: string
  has_key: boolean
  key: string
  model: string
}

export type GatewayDecision = {
  attempts: number
  burgr_pinned?: boolean | null
  burgr_status?: null | string
  burgr_why?: string[]
  content_mode?: null | string
  error_types?: string[]
  fell_back: boolean
  intent: null | string
  model_used?: null | string
  models_tried: string[]
  ok: boolean
  private_mode?: null | string
  retries: number
  tenant_id?: null | string
  total_ms: number
  ts: number
}

export type GatewayDecisions = {
  capacity: number
  decisions: GatewayDecision[]
  kept: number
}

export type GatewayField = {
  group: string
  help?: string
  label: string
  max?: number
  min?: number
  name: string
  overridden: boolean
  type: GatewayFieldKind
  value: boolean | number | string
  values?: string[]
}

export type GatewayFieldKind = 'bool' | 'enum' | 'float' | 'int' | 'text'

export type GatewayOverview = {
  answer_checks: {
    checked: number
    escalated: number
    failed: number
    reasons: Record<string, number>
  }
  burgr: {
    configured: boolean
    status: {
      breaker_open?: boolean
      content_mode?: string
      timeout_seconds?: number
    }
  }
  fields: GatewayField[]
  private_boxes: GatewayBox[]
  routing: { goal: string; goals: string[]; prompt_check: boolean }
  stats: GatewayStats
}

export type GatewaySettingsUpdate = {
  routing?: { goal?: string; prompt_check?: boolean }
  settings?: Record<string, boolean | number | string>
}

export type GatewayStats = {
  burgr_skipped_or_down?: number
  by_model?: Record<string, number>
  calls: number
  failed?: number
  fell_back?: number
  p50_ms?: number
  p95_ms?: number
  pinned?: number
  retried?: number
}

export type StaffMe = {
  isStaff: boolean
  sections: StaffSection[]
}

export type StaffSection = {
  description: string
  id: string
  title: string
}

const base = '/admin/ai-gateway'

export const getStaffMe = async (): Promise<StaffMe> =>
  (await axiosV6.get<StaffMe>('/admin/staff/me')).data

export const getGatewayOverview = async (): Promise<GatewayOverview> =>
  (await axiosV6.get<GatewayOverview>(`${base}/overview`)).data

export const getGatewayDecisions = async (params: {
  limit?: number
  onlyProblems?: boolean
  tenant?: string
}): Promise<GatewayDecisions> =>
  (await axiosV6.get<GatewayDecisions>(`${base}/decisions`, { params })).data

export const updateGatewaySettings = async (
  body: GatewaySettingsUpdate,
): Promise<GatewayOverview> =>
  (await axiosV6.put<GatewayOverview>(`${base}/settings`, body)).data

export const resetGatewaySettings = async (): Promise<GatewayOverview> =>
  (await axiosV6.post<GatewayOverview>(`${base}/settings/reset`, {})).data
