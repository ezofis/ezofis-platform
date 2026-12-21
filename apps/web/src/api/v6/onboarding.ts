import { axiosV6 } from '../axios'

/** Why the workspace counts as having Accounts Payable already (GET /onboarding/ap-status). */
export type ApSetupReason = 'apAgent' | 'apInvoiceAgent' | 'dmsFolder'

export interface ApSetupStatus {
  configured: boolean
  reason: ApSetupReason | null
}

export const onboardingApi = {
  /**
   * Whether AP is already set up in this workspace, however it was made (the AP setup, the workflow editor, MCP,
   * AI Chat, a Sandbox push): a workflow with an AP step, or a DMS folder.
   */
  apStatus: async (): Promise<ApSetupStatus> => {
    const { data } = await axiosV6.get('/onboarding/ap-status')
    return {
      configured: Boolean(data?.configured),
      reason: (data?.reason as ApSetupReason | null | undefined) ?? null,
    }
  },
}
