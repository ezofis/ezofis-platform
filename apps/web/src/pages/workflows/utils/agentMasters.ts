const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface MasterFormItem {
  name: string
  formId?: number | string
  id?: number | string
}

/** The form id the agents service accepts (a GUID), whichever field of the form list holds it. */
export const masterFormGuid = (f: MasterFormItem): null | string =>
  [f.formId, f.id].map((v) => String(v ?? '')).find((v) => GUID.test(v)) ?? null

/** `po_master` -> `Po master`. */
export const masterLabel = (name: string) => {
  const text = name.replace(/_/g, ' ').trim()
  return text.charAt(0).toUpperCase() + text.slice(1)
}
