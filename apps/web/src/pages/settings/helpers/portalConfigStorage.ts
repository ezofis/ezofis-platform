import {
  type ApiPortal,
  createPortal,
  deletePortal,
  getPublicPortal,
  listMyPortals,
  type PortalIds,
  type PortalPageExtra,
  publishPortal,
  updatePortal,
} from '@/api/v6/portals'
import authUserStore from '@/stores/authUserStore'

export type PortalAuthentication = {
  firstnameField: string
  formId: number | string
  loginType: string
  mailContent: { content: string; text: string }
  mailSubject: { content: string; text: string }
  noSignInValue: boolean
  notification: boolean
  passwordField: string
  passwordTypes: PortalPasswordType
  signInType: boolean
  socialLogin: string[]
  usernameField: string[]
}

export type PortalBrandingSnapshot = {
  applySurfaceBackground?: boolean
  brandName?: string
  colorPreferences?: {
    dark?: Record<string, string>
    light?: Record<string, string>
  }
  favicon?: string
  // Portal Configuration → Branding: this portal's own top bar color and logo
  headerColor?: string
  headerLogo?: string
  headerTextColor?: string
  logo?: string
}

export type PortalConfig = {
  authentication: PortalAuthentication
  branding?: PortalBrandingSnapshot
  createdAt: string
  createdBy: string
  createdByEmail: string
  description: string
  displayValues: string
  // Set by the portal API: Settings changes need the id and the etag
  etag?: string
  howItWorks: unknown[]
  id: number
  isDeleted: boolean
  // How users enter the portal: the dashboard, or straight to drafts / a new submission
  landingPageMode: PortalLandingPageMode
  // The key of the secure link; set only when the portal opens by it alone
  linkKey?: string
  loginType: PortalLoginType
  modifiedAt: string | null
  modifiedBy: string
  modifiedByEmail: string | null
  name: string
  // True only for an older portal that shares its number with another owner's
  ownerInLink?: boolean
  // Text and link blocks of the portal home (public page only)
  pages?: PortalPageExtra[]
  portalId?: string
  // Opens only by a hard-to-guess link, never by its number
  secureLink: boolean
  state?: 'draft' | 'published'
  superUser: string
  tenantId?: string
  workflow: string
  workflowId: number | string
  workflows: PortalWorkflowLink[]
  // How a workflow is shown on the portal. WORKFLOW follows the workflow's own
  // "Initiate using" setting; the others override it on this portal only.
  workflowViewFormat: PortalWorkflowViewFormat
}

export type PortalLandingPageMode = 'dashboard' | 'newSubmissionOnly'

export type PortalWorkflowViewFormat =
  'DOCUMENT' | 'DOCUMENT_FORM' | 'FORM' | 'WORKFLOW'

export const PORTAL_LANDING_PAGE_MODES: PortalLandingPageMode[] = [
  'dashboard',
  'newSubmissionOnly',
]

export const PORTAL_WORKFLOW_VIEW_FORMATS: PortalWorkflowViewFormat[] = [
  'WORKFLOW',
  'DOCUMENT_FORM',
  'FORM',
  'DOCUMENT',
]

// Portals saved before these settings existed keep today's behaviour.
export const toLandingPageMode = (value: unknown): PortalLandingPageMode =>
  PORTAL_LANDING_PAGE_MODES.includes(value as PortalLandingPageMode)
    ? (value as PortalLandingPageMode)
    : 'dashboard'

export const toWorkflowViewFormat = (
  value: unknown,
): PortalWorkflowViewFormat =>
  PORTAL_WORKFLOW_VIEW_FORMATS.includes(value as PortalWorkflowViewFormat)
    ? (value as PortalWorkflowViewFormat)
    : 'WORKFLOW'

export type PortalLoginType = 'applicationLogin' | 'emailOtp' | 'masterLogin'

export type PortalPasswordType = 'OTP' | 'PASSWORD'

export type PortalWorkflowLink = {
  category: unknown[]
  categoryFieldId: string
  categoryFieldMasterSync: unknown[]
  id: number | string
  name: string
  processInfo: unknown[]
}

type StoredPortalRecord = {
  contentJson?: string
  createdAt?: string
  createdBy?: string
  createdByEmail?: string
  description?: string
  displayValues?: string
  id?: number
  isDeleted?: boolean
  modifiedAt?: string | null
  modifiedBy?: string
  modifiedByEmail?: string | null
  name?: string
  secureLink?: boolean
  settingsJson?: string
  superUser?: string
  workflow?: string
  workflowId?: number | string
}

const emptyMail = { content: '', text: '' }

export const emptyPortalAuthentication = (): PortalAuthentication => ({
  firstnameField: '',
  formId: 0,
  loginType: 'EMAIL_LOGIN',
  mailContent: { ...emptyMail },
  mailSubject: { ...emptyMail },
  noSignInValue: false,
  notification: false,
  passwordField: '',
  passwordTypes: 'OTP',
  signInType: false,
  socialLogin: [],
  usernameField: [],
})

export const emptyPortalConfig = (): PortalConfig => ({
  authentication: emptyPortalAuthentication(),
  branding: {},
  createdAt: '',
  createdBy: '',
  createdByEmail: '',
  description: '',
  displayValues: '',
  howItWorks: [],
  id: 0,
  isDeleted: false,
  landingPageMode: 'dashboard',
  loginType: 'emailOtp',
  modifiedAt: null,
  modifiedBy: '0',
  modifiedByEmail: null,
  name: '',
  // The server turns this on for every new portal
  secureLink: true,
  superUser: '',
  tenantId: '',
  workflow: '',
  workflowId: '',
  workflows: [],
  workflowViewFormat: 'WORKFLOW',
})

const parseJson = (raw: unknown) => {
  if (!raw) return {}
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>
  }
  if (typeof raw !== 'string') return {}
  try {
    const parsed = JSON.parse(raw) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

const asStringArray = (value: unknown) =>
  Array.isArray(value) ? value.map((item) => String(item)) : []

export const loginTypeFromAuth = (
  authentication: PortalAuthentication,
): PortalLoginType => {
  if (authentication.loginType === 'MASTER_LOGIN') return 'masterLogin'
  if (authentication.loginType === 'APPLICATION_LOGIN')
    return 'applicationLogin'
  if (Number(authentication.formId) > 0) return 'masterLogin'
  return 'emailOtp'
}

export const applyLoginType = (
  loginType: PortalLoginType,
  authentication: PortalAuthentication,
): PortalAuthentication => {
  const allowSocial =
    loginType === 'masterLogin' || loginType === 'applicationLogin'

  return {
    ...authentication,
    formId: loginType === 'masterLogin' ? authentication.formId : 0,
    loginType:
      loginType === 'masterLogin'
        ? 'MASTER_LOGIN'
        : loginType === 'applicationLogin'
          ? 'APPLICATION_LOGIN'
          : 'EMAIL_LOGIN',
    passwordTypes:
      loginType === 'applicationLogin'
        ? 'PASSWORD'
        : loginType === 'masterLogin'
          ? authentication.passwordTypes
          : 'OTP',
    signInType: allowSocial ? authentication.signInType : false,
    socialLogin:
      allowSocial && authentication.signInType
        ? authentication.socialLogin
        : [],
  }
}

const mapStoredRecord = (record: StoredPortalRecord): PortalConfig => {
  const settings = parseJson(record.settingsJson)
  const content = parseJson(record.contentJson)
  const authRaw = (settings.authentication || {}) as Record<string, unknown>
  const workflowsRaw = Array.isArray(content.workflows) ? content.workflows : []

  const authentication: PortalAuthentication = {
    ...emptyPortalAuthentication(),
    firstnameField: String(authRaw.firstnameField || ''),
    formId: (authRaw.formId as number | string) ?? 0,
    loginType: String(authRaw.loginType || 'EMAIL_LOGIN'),
    mailContent:
      authRaw.mailContent && typeof authRaw.mailContent === 'object'
        ? (authRaw.mailContent as PortalAuthentication['mailContent'])
        : { ...emptyMail },
    mailSubject:
      authRaw.mailSubject && typeof authRaw.mailSubject === 'object'
        ? (authRaw.mailSubject as PortalAuthentication['mailSubject'])
        : { ...emptyMail },
    noSignInValue: Boolean(authRaw.noSignInValue),
    notification: Boolean(authRaw.notification),
    passwordField: String(authRaw.passwordField || ''),
    passwordTypes: authRaw.passwordTypes === 'PASSWORD' ? 'PASSWORD' : 'OTP',
    signInType:
      Boolean(authRaw.signInType) ||
      asStringArray(authRaw.socialLogin).length > 0,
    socialLogin: asStringArray(authRaw.socialLogin),
    usernameField: asStringArray(authRaw.usernameField),
  }

  const workflows: PortalWorkflowLink[] = workflowsRaw.map((item) => {
    const row = item as Record<string, unknown>
    return {
      category: Array.isArray(row.category) ? row.category : [],
      categoryFieldId: String(row.categoryFieldId || ''),
      categoryFieldMasterSync: Array.isArray(row.categoryFieldMasterSync)
        ? row.categoryFieldMasterSync
        : [],
      id: (row.id as number | string) ?? '',
      name: String(
        row.name || row.title || row.workflowName || row.workflow || '',
      ),
      processInfo: Array.isArray(row.processInfo) ? row.processInfo : [],
    }
  })

  if (workflows[0] && !workflows[0].name) {
    workflows[0] = {
      ...workflows[0],
      name: String(record.workflow || record.workflowId || workflows[0].id),
    }
  }

  const storedLoginType = String(settings.loginType || '')
  const storedMethods = asStringArray(settings.loginMethods)
  const loginType: PortalLoginType =
    storedLoginType === 'masterLogin' ||
    storedLoginType === 'applicationLogin' ||
    storedLoginType === 'emailOtp'
      ? storedLoginType
      : storedMethods.includes('masterLogin')
        ? 'masterLogin'
        : storedMethods.includes('applicationLogin')
          ? 'applicationLogin'
          : loginTypeFromAuth(authentication)

  const brandingRaw =
    settings.branding && typeof settings.branding === 'object'
      ? (settings.branding as PortalBrandingSnapshot)
      : {}

  return {
    authentication,
    branding: brandingRaw,
    createdAt: String(record.createdAt || ''),
    createdBy: String(record.createdBy || ''),
    createdByEmail: String(record.createdByEmail || ''),
    description: String(record.description || ''),
    displayValues: String(record.displayValues || settings.displayValues || ''),
    howItWorks: Array.isArray(content.howItWorks) ? content.howItWorks : [],
    id: Number(record.id || 0),
    isDeleted: Boolean(record.isDeleted),
    landingPageMode: toLandingPageMode(settings.landingPageMode),
    loginType,
    modifiedAt: record.modifiedAt ?? null,
    modifiedBy: String(record.modifiedBy || '0'),
    modifiedByEmail: record.modifiedByEmail ?? null,
    name: String(record.name || ''),
    secureLink: record.secureLink === true,
    superUser: String(record.superUser || ''),
    tenantId: String(settings.tenantId || ''),
    workflow: String(record.workflow || workflows[0]?.name || ''),
    workflowId: record.workflowId ?? workflows[0]?.id ?? '',
    workflows,
    workflowViewFormat: toWorkflowViewFormat(settings.workflowViewFormat),
  }
}

export const toStoredPortalRecord = (
  portal: PortalConfig,
): StoredPortalRecord => {
  const primaryWorkflow = portal.workflows[0]

  return {
    contentJson: JSON.stringify({
      howItWorks: portal.howItWorks,
      workflows: portal.workflows.map((workflow) => ({
        category: workflow.category,
        categoryFieldId: workflow.categoryFieldId,
        categoryFieldMasterSync: workflow.categoryFieldMasterSync,
        id: Number(workflow.id) || workflow.id,
        name: workflow.name,
        processInfo: workflow.processInfo,
      })),
    }),
    createdAt: portal.createdAt,
    createdBy: portal.createdBy,
    createdByEmail: portal.createdByEmail,
    description: portal.description,
    displayValues: portal.displayValues,
    id: portal.id,
    isDeleted: portal.isDeleted,
    modifiedAt: portal.modifiedAt,
    modifiedBy: portal.modifiedBy,
    modifiedByEmail: portal.modifiedByEmail,
    name: portal.name,
    secureLink: portal.secureLink,
    superUser: portal.superUser,
    workflow: primaryWorkflow?.name || portal.workflow,
    workflowId: primaryWorkflow?.id ?? portal.workflowId,
    settingsJson: JSON.stringify({
      authentication: portal.authentication,
      branding: portal.branding || {},
      displayValues: portal.displayValues,
      landingPageMode: portal.landingPageMode,
      loginType: portal.loginType,
      tenantId: portal.tenantId || '',
      workflowViewFormat: portal.workflowViewFormat,
    }),
  }
}

// The API's link names the owner only when the portal number is not enough
export const linkNamesOwner = (url?: string) => /[?&]userId=/.test(url || '')

export const publicLinkIds = (
  ids: PortalIds,
  ownerInLink?: boolean,
): PortalIds => ({
  tenantId: ids.tenantId,
  userId: ownerInLink ? ids.userId : undefined,
})

const PORTAL_KEY = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i

/** Whether a /portals/… address carries a key rather than a portal number. */
export const isPortalKey = (value: unknown) => PORTAL_KEY.test(String(value))

/** The key in a link the API made, when that portal opens only by key. */
export const keyInLink = (url?: string) => {
  const last = (url || '').split('?')[0].split('/').pop()
  return isPortalKey(last) ? last : undefined
}

const toPortalConfig = (portal: ApiPortal): PortalConfig => {
  const config = mapStoredRecord(portal.record as StoredPortalRecord)
  return {
    ...config,
    etag: portal.etag,
    linkKey: config.secureLink ? portal.portal_id : undefined,
    ownerInLink: linkNamesOwner(portal.url),
    portalId: portal.portal_id,
    state: portal.state,
  }
}

export const listPortalConfigs = async () => {
  const result = await listMyPortals()
  return {
    data: (result.data?.portals || []).map(toPortalConfig),
    error: result.error,
  }
}

export const savePortalConfig = async (portal: PortalConfig) => {
  const record = toStoredPortalRecord(portal)

  if (portal.portalId && portal.etag) {
    const saved = await updatePortal(
      portal.portalId,
      portal.etag,
      portal.name,
      record,
    )
    return { error: saved.error }
  }

  // A portal made in Settings is live at once, as it always was
  const created = await createPortal(portal.name, record)
  if (!created.data) return { error: created.error }
  const { etag, portal: draft } = created.data
  const published = await publishPortal(draft.portal_id, etag)
  // Leave nothing half made, so saving again does not make a second portal
  if (published.error) await deletePortal(draft.portal_id, etag)
  return { error: published.error }
}

export const deletePortalConfig = async (portal: PortalConfig) => {
  if (!portal.portalId || !portal.etag) return { error: '' }
  const result = await deletePortal(portal.portalId, portal.etag)
  return { error: result.error }
}

export const nextPortalId = (portals: Array<{ id?: number }> = []) => {
  const maxId = portals.reduce(
    (max, item) => Math.max(max, Number(item.id) || 0),
    0,
  )
  return maxId + 1
}

export const getPortalConfig = async (
  id: string | number,
  ids?: PortalIds,
  preview?: string,
) => {
  const session = authUserStore.getState().session
  const key = isPortalKey(id) ? String(id) : undefined
  const result = await getPublicPortal(
    String(id),
    key
      ? { key }
      : {
          tenantId: ids?.tenantId || session?.tenantId || '',
          userId: ids?.userId,
        },
    preview,
  )
  if (!result.data) {
    const missing = result.status === 404 || result.status === 400
    return {
      data: null as PortalConfig | null,
      error: missing ? '' : result.error,
    }
  }

  return {
    data: {
      ...mapStoredRecord(result.data.record as StoredPortalRecord),
      linkKey: key,
      pages: result.data.pages,
    } as PortalConfig | null,
    error: '',
  }
}

export const getPortalPublicUrl = (id: string | number, ids?: PortalIds) => {
  const path = `/portals/${id}`
  const params = new URLSearchParams()
  if (ids?.tenantId) params.set('tenantId', ids.tenantId)
  if (ids?.userId) params.set('userId', ids.userId)
  const query = params.toString()
  const suffix = query ? `?${query}` : ''

  if (typeof window === 'undefined') return `${path}${suffix}`
  return `${window.location.origin}${path}${suffix}`
}

// A secure link is the key alone; an older one is the number and the tenant
export const getPortalShareUrl = (
  number: string | number,
  ids: PortalIds,
  options: { key?: string; ownerInLink?: boolean } = {},
) =>
  options.key
    ? getPortalPublicUrl(options.key)
    : getPortalPublicUrl(number, publicLinkIds(ids, options.ownerInLink))
