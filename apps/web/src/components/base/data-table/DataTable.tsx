import { flexRender, type Table as TanstackTable } from '@tanstack/react-table'
import {
  type ComponentProps,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import type { MenuPage } from '@/components/common/menuPageEmptyStates'
import Icon from '@/components/base/icon/Icon'
import Skeleton from '@/components/base/Skeleton'
import Table from '@/components/base/table/Table'
import Tbody from '@/components/base/table/Tbody'
import Td from '@/components/base/table/Td'
import Thead from '@/components/base/table/Thead'
import Tr from '@/components/base/table/Tr'
import ListEmptyState, {
  MENU_LIST_EMPTY_CONTAINER_CLASS,
} from '@/components/common/ListEmptyState'
import { useIsMobile } from '@/hooks/useIsMobile'
import cn from '@/utils/cn'
import type { RowSize } from './types'
import fitColumnsToWidth, {
  columnSizingEquals,
} from './helpers/fitColumnsToWidth'
import getColumnPinnedStyles from './helpers/getColumnPinnedStyles'
import hasTableRowsWithData from './helpers/hasTableRowsWithData'
import TableActionBar, { type TableActionButton } from './TableActionBar'
import TableBulkActionBar, { type TableBulkAction } from './TableBulkActionBar'
import TableCards from './TableCards'
import TableEllipsis, {
  shouldAllowCellOverflow,
  shouldDisableTableEllipsis,
} from './TableEllipsis'
import TableEmptyState from './TableEmptyState'
import TableHeaderCell from './TableHeaderCell'
import TableSkeleton from './TableSkeleton'

interface Props<TData> extends ComponentProps<'table'> {
  isReLoading: boolean
  table: TanstackTable<TData>
  /** ✅ Custom actions for action bar */
  actions?: TableActionButton[]
  /** Actions for the bar shown while rows are selected. */
  bulkActions?: TableBulkAction[]
  component?: any
  emptyDescription?: string
  emptyIcon?: string
  /** Menu page for contextual empty states (initial vs filtered). */
  emptyPage?: MenuPage
  emptyTitle?: string
  /** Infinite-scroll / load-more support */
  hasMore?: boolean
  /** Hides the built-in table action bar (search, export, etc.). */
  hideActionBar?: boolean
  hideExport?: boolean
  hideFilters?: boolean
  hideGrouping?: boolean
  /** Hides "N Items" on group rows but keeps the same row spacing. */
  hideGroupItemCountOnHover?: boolean
  hideReload?: boolean
  hideSearch?: boolean
  isLoading?: boolean

  isLoadingMore?: boolean
  /**
   * When true, TanStack pinned columns will be sticky.
   * Parent table must provide columnPinning state.
   */
  isSticky?: boolean
  loadingMoreText?: string

  loadMoreOffset?: number
  loadMoreText?: string
  pageSize?: number
  rowSize?: RowSize
  stickyHeader?: boolean
  /** Table body height. Example: 500 or 'calc(100vh - 340px)' */
  tableBodyMaxHeight?: string | number
  onEmptyPrimaryAction?: () => void

  onLoadMore?: () => void

  onReload: () => void
  onRowClick?: (row: any) => void
  onRowSizeChange?: (rowSize: RowSize) => void
}

const rowSizeClassNames = {
  comfortable: 'py-3',
  compact: 'py-2',
  default: 'py-2.5',
}

const getStickyColumnStyle = <TData,>(
  column: any,
  table: TanstackTable<TData>,
  isSticky: boolean,
  options?: { isHeader?: boolean },
) => {
  if (!isSticky) return undefined

  return {
    ...getColumnPinnedStyles(column, table),
    background: options?.isHeader
      ? 'var(--gray-2)'
      : 'var(--pinned-bg, var(--surface))',
  }
}

const DataTable = <TData,>({
  actions,
  bulkActions,
  component,
  emptyDescription,
  emptyIcon,
  emptyPage,
  emptyTitle,
  hasMore = false,
  hideActionBar = false,
  hideExport = false,
  hideFilters = false,
  hideGrouping = false,
  hideGroupItemCountOnHover = false,
  hideReload = false,
  hideSearch = false,
  isLoading,
  isLoadingMore = false,
  isReLoading,
  isSticky = false,
  loadingMoreText = 'Loading more...',
  loadMoreOffset = 120,
  loadMoreText = 'Scroll down to load more',
  pageSize,
  rowSize: rowSizeProp,
  stickyHeader = false,
  table,
  tableBodyMaxHeight,
  onEmptyPrimaryAction,
  onLoadMore,
  onReload,
  onRowClick,
  onRowSizeChange,
}: Props<TData>) => {
  const [internalRowSize, setInternalRowSize] = useState<RowSize>('default')
  const [containerWidth, setContainerWidth] = useState(0)
  // Phone: rows are shown as cards. Tablet: columns keep their width and the table scrolls sideways.
  const isPhone = useIsMobile()
  const isNarrow = useIsMobile(1023)
  const rowSize = rowSizeProp ?? internalRowSize
  const setRowSize = onRowSizeChange ?? setInternalRowSize
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const loadMoreLockRef = useRef(false)
  const hasUserResizedRef = useRef(false)

  const rows = table.getRowModel().rows
  const hasData = hasTableRowsWithData(table)
  const showEmptyState = !isLoading && !hasData
  const showDataRows = !isLoading && hasData
  const showInitialLoading = Boolean(isLoading && !hasData)
  const showMenuEmptyPanel = showEmptyState && Boolean(emptyPage)
  const showTableLayout =
    hasData || (!showInitialLoading && !showMenuEmptyPanel)
  const visibleColumns = table.getVisibleLeafColumns()
  const visibleColumnCount = Math.max(1, visibleColumns.length)
  const visibleColumnKey = visibleColumns.map((column) => column.id).join('|')
  const useScrollContainer = Boolean(tableBodyMaxHeight || onLoadMore)
  const isResizingColumn = table.getState().columnSizingInfo.isResizingColumn

  const getCellPinnedStyle = useCallback(
    (column: any) =>
      isSticky
        ? getStickyColumnStyle(column, table, isSticky)
        : getColumnPinnedStyles(column, table),
    [isSticky, table],
  )

  const handleScroll = useCallback(() => {
    const container = scrollRef.current
    if (!container || !hasMore || isLoadingMore || isLoading || !onLoadMore)
      return

    const reachedBottom =
      container.scrollTop + container.clientHeight >=
      container.scrollHeight - loadMoreOffset

    if (!reachedBottom || loadMoreLockRef.current) return

    loadMoreLockRef.current = true
    onLoadMore()

    globalThis.setTimeout(() => {
      loadMoreLockRef.current = false
    }, 350)
  }, [hasMore, isLoadingMore, isLoading, loadMoreOffset, onLoadMore])

  useEffect(() => {
    if (isResizingColumn) {
      hasUserResizedRef.current = true
    }
  }, [isResizingColumn])

  useLayoutEffect(() => {
    if (!showTableLayout) return

    const container = scrollRef.current
    if (!container) return

    const updateWidth = () => {
      setContainerWidth(container.clientWidth)
    }

    updateWidth()

    const observer = new ResizeObserver((entries) => {
      window.requestAnimationFrame(() => {
        const entry = entries[0]
        if (!entry) return

        setContainerWidth((prev) => {
          const newWidth = Math.round(entry.contentRect.width)
          return Math.abs(prev - newWidth) > 1 ? newWidth : prev
        })
      })
    })

    observer.observe(container)
    return () => observer.disconnect()
  }, [showTableLayout, isPhone])

  useLayoutEffect(() => {
    if (
      isNarrow ||
      !showTableLayout ||
      hasUserResizedRef.current ||
      containerWidth <= 0
    ) {
      return
    }

    const nextSizing = fitColumnsToWidth(table, containerWidth)
    if (!nextSizing) return

    if (columnSizingEquals(table.getState().columnSizing, nextSizing)) {
      return
    }

    table.setColumnSizing(nextSizing)
  }, [containerWidth, isNarrow, showTableLayout, table, visibleColumnKey])

  const renderTableContent = () => {
    if (showInitialLoading) {
      return (
        <div className='flex min-h-[240px] flex-1 flex-col items-center justify-center gap-3 p-12'>
          <Skeleton className='size-14 rounded-full' />
          <Skeleton className='h-4 w-56' />
          <Skeleton className='h-3 w-72' />
        </div>
      )
    }

    if (showMenuEmptyPanel) {
      return (
        <ListEmptyState
          containerClassName={MENU_LIST_EMPTY_CONTAINER_CLASS}
          page={emptyPage!}
          table={table}
          fill
          onPrimaryAction={onEmptyPrimaryAction}
        />
      )
    }

    if (isPhone && showDataRows) {
      return (
        <TableCards
          maxHeight={tableBodyMaxHeight}
          scrollRef={scrollRef}
          table={table}
          loadMoreText={
            isLoadingMore ? loadingMoreText : hasMore ? loadMoreText : null
          }
          onRowClick={onRowClick}
          onScroll={useScrollContainer ? handleScroll : undefined}
        />
      )
    }

    if (showTableLayout) {
      const scrollContainerClass = useScrollContainer
        ? 'relative ez-scrollbar'
        : 'flex items-start'

      let stickyHeaderClass = 'scrollbar overflow-x-auto'
      if (stickyHeader) {
        stickyHeaderClass = 'minimal-scrollbar min-h-0 flex-1 overflow-auto'
      } else if (useScrollContainer) {
        stickyHeaderClass = 'scrollbar overflow-auto'
      }

      let theadStickyClass = ''
      if (stickyHeader) {
        theadStickyClass = cn(
          'sticky top-0 bg-[var(--gray-2)] shadow-sm',
          isSticky ? 'z-30' : 'z-10',
        )
      }

      return (
        <div
          className={cn('w-full', scrollContainerClass, stickyHeaderClass)}
          ref={scrollRef}
          style={
            tableBodyMaxHeight
              ? {
                  maxHeight: tableBodyMaxHeight,
                  minHeight: tableBodyMaxHeight,
                }
              : undefined
          }
          onScroll={useScrollContainer ? handleScroll : undefined}
        >
          <Table
            className='table-fixed'
            style={{
              minWidth: '100%',
              width: Math.max(table.getTotalSize(), containerWidth || 0),
            }}
          >
            <Thead className={theadStickyClass}>
              {table.getHeaderGroups().map((headerGroup) => (
                <Tr key={headerGroup.id}>
                  {headerGroup.headers.map((header) => (
                    <TableHeaderCell
                      header={header}
                      key={header.id}
                      table={table}
                      style={getStickyColumnStyle(
                        header.column,
                        table,
                        isSticky,
                        { isHeader: true },
                      )}
                    />
                  ))}
                </Tr>
              ))}
            </Thead>

            {isLoading && (
              <TableSkeleton
                pageSize={pageSize}
                rowSizeClassNames={rowSizeClassNames[rowSize]}
                table={table}
              />
            )}

            {showEmptyState && (
              <TableEmptyState
                emptyDescription={emptyDescription}
                emptyIcon={emptyIcon}
                emptyTitle={emptyTitle}
                page={emptyPage}
                table={table}
                onPrimaryAction={onEmptyPrimaryAction}
              />
            )}

            {showDataRows && (
              <Tbody>
                {rows.map((row) => {
                  const isGroup =
                    (row.original as any)?.rowType === 'group' ||
                    (row.original as any)?.type === 'group'
                  const isExpanded = row.getIsExpanded()

                  if (isGroup) {
                    const groupItems =
                      (row.subRows?.map(
                        (subRow) => subRow.original,
                      ) as any[]) ??
                      (row.original as any).items ??
                      []
                    // PO amount is a single value shared by every request
                    // against the same PO — take it once, don't sum it.
                    const poTotal = Number(
                      groupItems.find(
                        (item: any) =>
                          Number(item['WksH1Mrs42X4J9AHgoBtw']) > 0,
                      )?.['WksH1Mrs42X4J9AHgoBtw'] || 0,
                    )
                    const invoiceTotal = groupItems.reduce(
                      (acc: number, item: any) =>
                        acc + Number(item['suyqsm0SYii_8vsj4p0c_'] || 0),
                      0,
                    )
                    const isMatch =
                      Math.abs(poTotal - invoiceTotal) < 0.01 && poTotal > 0
                    const showAmounts =
                      groupItems.length > 0 &&
                      (groupItems[0]['WksH1Mrs42X4J9AHgoBtw'] !== undefined ||
                        groupItems[0]['suyqsm0SYii_8vsj4p0c_'] !== undefined)

                    return (
                      <Tr
                        className='group/header cursor-pointer bg-[var(--gray-1)] transition-all hover:bg-[var(--gray-2)]'
                        key={row.id}
                        onClick={() => row.toggleExpanded()}
                      >
                        <Td
                          colSpan={visibleColumnCount}
                          className={cn(
                            'border-b border-[var(--gray-2)] py-3.5',
                            hideGroupItemCountOnHover && 'min-h-8',
                          )}
                        >
                          <div className='sticky left-0 flex w-fit items-center gap-2.5'>
                            <Icon
                              name='tabler:chevron-right'
                              className={cn(
                                'size-4 shrink-0 text-[var(--gray-8)] transition-transform duration-200',
                                isExpanded && 'rotate-90',
                              )}
                            />
                            <Icon
                              className='size-4 shrink-0 text-[var(--primary-9)]'
                              name='tabler:stack-2'
                            />
                            <span className='text-15 font-semibold whitespace-nowrap text-[var(--gray-13)]'>
                              {(() => {
                                const raw = (row.original as any).group
                                if (!raw) return 'No Group'
                                const str = String(raw).trim()
                                if (/^root(\s*\(|\b)/i.test(str)) {
                                  return str.replace(/^root/i, 'No Group')
                                }
                                return str
                              })()}
                            </span>
                            {showAmounts && (
                              <div
                                className={cn(
                                  'flex items-center gap-4 rounded border px-3 py-1.5 text-xs font-normal',
                                  isMatch
                                    ? 'border-[var(--green-3)] bg-[var(--green-2)]'
                                    : 'border-[var(--gray-3)] bg-surface',
                                )}
                              >
                                <span className='flex items-center gap-1.5'>
                                  <span
                                    className={cn(
                                      'text-[10px] font-normal uppercase',
                                      isMatch
                                        ? 'text-[var(--green-9)]'
                                        : 'text-[var(--gray-9)]',
                                    )}
                                  >
                                    PO
                                  </span>
                                  <span
                                    className={
                                      isMatch
                                        ? 'text-[var(--green-11)]'
                                        : 'text-[var(--secondary-9)]'
                                    }
                                  >
                                    ${poTotal.toFixed(2)}
                                  </span>
                                </span>
                                <span className='flex items-center gap-1.5'>
                                  <span
                                    className={cn(
                                      'text-[10px] font-normal uppercase',
                                      isMatch
                                        ? 'text-[var(--green-9)]'
                                        : 'text-[var(--gray-9)]',
                                    )}
                                  >
                                    Inv
                                  </span>
                                  <span
                                    className={
                                      isMatch
                                        ? 'text-[var(--green-11)]'
                                        : 'text-[var(--primary-9)]'
                                    }
                                  >
                                    ${invoiceTotal.toFixed(2)}
                                  </span>
                                </span>
                              </div>
                            )}
                          </div>
                        </Td>
                      </Tr>
                    )
                  }

                  return (
                    <Tr
                      key={row.id}
                      className={cn(
                        'relative border-b border-[var(--gray-2)] transition-all [--pinned-bg:var(--surface)] hover:z-10 hover:bg-[var(--gray-1)] hover:shadow-sm hover:[--pinned-bg:var(--gray-1)]',
                        onRowClick && 'cursor-pointer',
                      )}
                      onClick={onRowClick ? () => onRowClick(row) : undefined}
                    >
                      {row.getVisibleCells().map((cell) => {
                        const allowOverflow = shouldAllowCellOverflow(
                          cell.column.id,
                          cell.column.columnDef.meta?.disableEllipsis,
                        )
                        const pinnedStyle =
                          getCellPinnedStyle(cell.column) || {}

                        return (
                          <Td
                            key={cell.id}
                            style={pinnedStyle}
                            className={cn(
                              'group/dtcell',
                              allowOverflow
                                ? 'overflow-visible'
                                : 'max-w-0 overflow-visible',
                              rowSizeClassNames[rowSize],
                              cell.column.columnDef.meta?.className,
                            )}
                            data-datatable-actions={
                              allowOverflow ? true : undefined
                            }
                          >
                            <TableEllipsis
                              disabled={shouldDisableTableEllipsis(
                                cell.column.id,
                                cell.column.columnDef.meta?.disableEllipsis,
                              )}
                            >
                              {flexRender(
                                cell.column.columnDef.cell,
                                cell.getContext(),
                              )}
                            </TableEllipsis>
                          </Td>
                        )
                      })}
                    </Tr>
                  )
                })}

                {isLoadingMore ? (
                  <Tr>
                    <Td
                      className='py-4 text-center text-sm font-semibold text-[var(--gray-9)]'
                      colSpan={visibleColumnCount}
                    >
                      {loadingMoreText}
                    </Td>
                  </Tr>
                ) : hasMore ? (
                  <Tr>
                    <Td
                      className='py-4 text-center text-sm font-semibold text-[var(--primary-9)]'
                      colSpan={visibleColumnCount}
                    >
                      {loadMoreText}
                    </Td>
                  </Tr>
                ) : null}
              </Tbody>
            )}
          </Table>
        </div>
      )
    }

    return null
  }

  return (
    <div
      className={cn(
        'flex w-full flex-col',
        stickyHeader && 'h-full min-h-0 flex-1',
      )}
    >
      {!hideActionBar && (
        <TableActionBar
          actions={actions} // ✅ pass through
          className={cn('mb-4')}
          component={component}
          hideExport={hideExport}
          hideFilters={hideFilters}
          hideGrouping={hideGrouping}
          hideReload={hideReload}
          hideSearch={hideSearch}
          isReloading={isReLoading}
          rowSize={rowSize}
          table={table}
          onReload={onReload}
          onRowSizeChange={setRowSize}
        />
      )}

      <div
        className={cn(
          'flex w-full overflow-hidden rounded-xl border border-[var(--gray-3)] bg-surface shadow-sm',
          stickyHeader ? 'min-h-0 flex-1 flex-col' : '',
        )}
      >
        {renderTableContent()}
      </div>

      <TableBulkActionBar actions={bulkActions} table={table} />
    </div>
  )
}

DataTable.displayName = 'DataTable'
export default DataTable
