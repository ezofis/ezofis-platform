/** The tabs of the new field settings panel. */
export type FieldSettingsTab =
  'advanced' | 'fill' | 'rules' | 'setup' | 'validation'

/** Whether a section on `tab` (default: setup) shows while `open` is the open tab. */
export const isOnFieldTab = (
  open: FieldSettingsTab,
  tab: FieldSettingsTab | FieldSettingsTab[] | undefined,
) => (tab === undefined ? open === 'setup' : [tab].flat().includes(open))
