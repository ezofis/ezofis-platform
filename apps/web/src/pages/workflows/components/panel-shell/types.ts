/**
 * What the builder (PropertiesPanel) hands to a step panel drawn in the shared
 * shell: the step's identity and the header/footer actions it already owns.
 */
export interface PanelChrome {
  icon: string
  title: string
  iconColor?: string
  onCancel: () => void
  onClose: () => void
  /** Missing when the step can't be deleted (root trigger, success step). */
  onDelete?: () => void
  /** Missing when there is no next step. */
  onNext?: () => void
  /** Missing when there is no previous step. */
  onPrev?: () => void
  onRename: (label: string) => void
  onSave: () => void
}

/** Something on the step that still needs setting, shown in the header and on its tab. */
export interface PanelIssue<TabId extends string = string> {
  message: string
  tab: TabId
  /** The card to scroll to and highlight on "Fix it": a PanelCard's fixId. */
  spot?: string
}

export interface PanelTab<TabId extends string = string> {
  id: TabId
  label: string
  /** A neutral count shown next to the label (for example, the number of routes). */
  count?: number
  /** Whether anything on the tab is set up; ignored while the tab has something to fix. */
  state?: 'done' | 'off'
}
