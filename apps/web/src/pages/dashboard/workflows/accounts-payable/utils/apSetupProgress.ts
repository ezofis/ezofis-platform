import authUserStore from '@/stores/authUserStore'

/**
 * What an AP setup run has created so far in this workspace. A run that fails part-way is carried on from here when
 * Activate is clicked again, so it reuses its own folder and forms, never something the user made with the same name.
 */
export type ApSetupProgress = {
  folderId?: string
  formId?: string
  masterFormId?: string
  workflowId?: string
}

const key = () =>
  `ezofis.apSetupProgress.${authUserStore.getState().session?.tenantId || ''}`

export const readApSetupProgress = (): ApSetupProgress => {
  try {
    const raw = localStorage.getItem(key())
    return raw ? (JSON.parse(raw) as ApSetupProgress) : {}
  } catch {
    return {}
  }
}

export const saveApSetupProgress = (patch: ApSetupProgress) => {
  try {
    localStorage.setItem(
      key(),
      JSON.stringify({ ...readApSetupProgress(), ...patch }),
    )
  } catch {
    // Storage blocked: a retry then makes new items with free names.
  }
}

export const clearApSetupProgress = () => {
  try {
    localStorage.removeItem(key())
  } catch {
    // ignore
  }
}
