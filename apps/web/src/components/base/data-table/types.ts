import '@tanstack/react-table'
import type { RowData } from '@tanstack/react-table'

declare module '@tanstack/react-table' {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  interface ColumnMeta<TData extends RowData, TValue> {
    className?: string
    /** Plain value written by TableExport when the row has no top-level key for this column. */
    exportValue?: (row: any) => unknown
    /** Skip DataTable 2-line ellipsis wrap (icons, actions, pills, etc.). */
    disableEllipsis?: boolean
    headerAlign?: 'left' | 'center' | 'right'
    headerClassName?: string
    label?: string
    showMenu?: boolean
    /** Left out of TableExport (an internal column, not data). */
    skipExport?: boolean
  }
}

export interface Column {
  id: string
  label: string
  className?: string
  enableGrouping?: boolean
  enableHiding?: boolean
  enablePinning?: boolean
  enableResizing?: boolean
  enableSorting?: boolean
  /** Header used in exports when it should differ from the on-screen label. */
  exportLabel?: string
  /**
   * Plain-text/number value for exports. Columns without it are left out of
   * exports, since their cells render pills, icons or menus.
   */
  exportValue?: (row: any) => string | number | null | undefined
  hideHeader?: boolean
  isDisplayColumn?: boolean
  minSize?: number
  showMenu?: boolean
  size?: number
  renderCell?: (row: any, index?: number) => React.ReactNode
}

export interface Row extends Record<string, unknown> {
  group: string
  id: string
  subRows: Row[]
  rowType?: 'group' | 'item'
  type?: string
}

export type RowSize = 'default' | 'compact' | 'comfortable'

export interface SearchState {
  id: string
  value: string
}
