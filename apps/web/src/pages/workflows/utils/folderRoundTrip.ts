/** Workflow settings → create a folder → back to the same settings, in one tab. */
const KEY = 'ezofis_workflow_folder_round_trip'

export const CREATE_FOLDER_EVENT = 'ezofis:workflow-create-folder'

export type FolderRoundTrip = {
  folderId?: string
  /** Set once the folder screen is sending the person back. */
  returning?: boolean
  workflowId: string
}

export function readFolderRoundTrip(): FolderRoundTrip | null {
  try {
    return JSON.parse(sessionStorage.getItem(KEY) || 'null')
  } catch {
    return null
  }
}

export function saveFolderRoundTrip(value: FolderRoundTrip | null) {
  if (value) sessionStorage.setItem(KEY, JSON.stringify(value))
  else sessionStorage.removeItem(KEY)
}
