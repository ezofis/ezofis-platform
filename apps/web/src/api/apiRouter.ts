import { axiosV6 } from './axios'
import { authApiV6 } from './v6/auth'

// --- AUTH ROUTER ---

export const signUp = async (payload: any) => {
  // Map generic payload to the specific V6 payload interface
  const v6Payload = {
    appVersion: '1.0.0',
    databaseName: null,
    email: payload.email,
    firstName: payload.firstName,
    lastName: payload.lastName,
    licenseType: payload.licenseType || 3,
    loginType: payload.loginType,
    name: payload.firstName + ' ' + payload.lastName,
    organizationName: payload.organisation, // Note the 'z' vs 's'
    password: payload.password,
    platform: 'Windows',
    signupSource: 'Web',
    startInSandbox: Boolean(payload.startInSandbox),
    tenantId: null,
  }
  return await authApiV6.signUp(v6Payload)
}

export const sendMailOTP = async (payload: any) => {
  return await authApiV6.sendMailOTP(payload)
}

export const verifyMailOTP = async (payload: any) => {
  return await authApiV6.verifyMailOTP(payload)
}

export const login = async (
  payload: any,
  tenantId?: string | number,
  options?: { persistIdentity?: boolean },
) => {
  // If tenantId is already provided (from selection UI), go straight to login
  if (tenantId) {
    return await authApiV6.login(
      {
        email: payload.email,
        password: payload.password,
        tenantId: String(tenantId),
      },
      options,
    )
  }

  // Otherwise, first fetch tenants for this email
  const tenantRes = await authApiV6.getTenants(payload.email)
  if (tenantRes.error) return tenantRes

  const tenants = tenantRes.data?.tenants || []

  if (tenants.length === 0) {
    return {
      data: null,
      error: 'No account found for this email. Use Sign Up to create one.',
    }
  }

  if (tenants.length > 1) {
    // Return 300 to trigger the tenant selection UI in SignInForm.tsx
    // Map V6 tenant structure to what the UI expects (id, name, email)
    return {
      data: tenants.map((t: any) => ({
        email: payload.email,
        id: t.tenantId,
        name: t.name,
      })),
      status: 300,
    }
  }

  // Only one tenant, proceed to login automatically
  return await authApiV6.login(
    {
      email: payload.email,
      password: payload.password,
      tenantId: tenants[0].tenantId,
    },
    options,
  )
}

export const socialLogin = async (
  payload: any,
  tenantId?: string | number,
  options?: { persistIdentity?: boolean },
) => {
  // If tenantId is already provided, go straight to social login
  if (tenantId) {
    return await authApiV6.socialLogin(
      {
        email: payload.email,
        provider: (payload.loginType || payload.provider || '').toUpperCase(),
        tenantId: String(tenantId),
      },
      options,
    )
  }

  // Otherwise, first fetch tenants for this email
  const tenantRes = await authApiV6.getTenants(payload.email)
  if (tenantRes.error) return tenantRes

  const tenants = tenantRes.data?.tenants || []

  if (tenants.length === 0) {
    return {
      data: null,
      error: 'No account found for this email. Use Sign Up to create one.',
    }
  }

  if (tenants.length > 1) {
    // Return 300 to trigger the tenant selection UI in SignInForm.tsx
    return {
      data: tenants.map((t: any) => ({
        email: payload.email,
        id: t.tenantId,
        name: t.name,
      })),
      status: 300,
    }
  }

  // Only one tenant, proceed to social login automatically
  return await authApiV6.socialLogin(
    {
      email: payload.email,
      provider: (payload.loginType || payload.provider || '').toUpperCase(),
      tenantId: tenants[0].tenantId,
    },
    options,
  )
}

export const userSession = async () => {
  return await authApiV6.getSession()
}

export const savePreQuestions = async (
  userId: string | number,
  payload: any,
) => {
  const response: any = {
    data: '',
    error: '',
  }
  try {
    const { data, status } = await axiosV6({
      data: JSON.stringify(payload),
      method: 'PUT',
      url: `/Users/${userId}/pre-questions`,
    })
    if (status !== 200 && status !== 201) {
      throw new Error('invalid status code')
    }
    response.data = data
  } catch (e: any) {
    console.error(e)
    response.error =
      e.response?.data?.message || e.message || 'error saving pre-questions'
  }
  return response
}

export const saveUserConfiguration = async (
  userId: string | number,
  payload: { message: string },
) => {
  const response: any = {
    data: '',
    error: '',
  }
  try {
    const { data, status } = await axiosV6({
      data: JSON.stringify(payload),
      method: 'POST',
      url: `/users/${userId}/configuration`,
    })
    if (status !== 200 && status !== 201 && status !== 204) {
      throw new Error('invalid status code')
    }
    response.data = data
  } catch (e: any) {
    console.error(e)
    response.error =
      e.response?.data?.message ||
      e.message ||
      'error saving user configuration'
  }
  return response
}

export const apiRouter = {
  login,
  savePreQuestions,
  saveUserConfiguration,
  sendMailOTP,
  signUp,
  socialLogin,
  userSession,
  verifyMailOTP,
}

export default apiRouter
