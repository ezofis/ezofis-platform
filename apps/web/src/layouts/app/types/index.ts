export interface Menu {
  icon: string
  label: string
  route: string
  /** A count shown beside the item (e.g. license requests waiting for staff). */
  badge?: number
  permissionKey?: string
}

export interface MenuGroup {
  items: Menu[]
  label: string
}

export type Menus = MenuGroup[]
