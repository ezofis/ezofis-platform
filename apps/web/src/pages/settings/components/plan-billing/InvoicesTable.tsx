import type { AxiosError } from 'axios'
import { useLingui } from '@lingui/react/macro'
import { useMutation } from '@tanstack/react-query'
import { useEffect, useMemo, useState } from 'react'
import type { Column } from '@/components/base/data-table/types'
import type { ItemGroup } from '@/types/item'
import { getV6ApiErrorMessage } from '@/api/v6/auth'
import IconButton from '@/components/base/button/IconButton'
import DataTable from '@/components/base/data-table/DataTable'
import useDataTable from '@/components/base/data-table/hooks/useDataTable'
import useDataTableState from '@/components/base/data-table/hooks/useDataTableState'
import Icon from '@/components/base/icon/Icon'
import Modal from '@/components/base/Modal'
import showToast from '@/components/base/toast/showToast'
import DocumentPreviewViewer from '@/components/common/document-preview/DocumentPreviewViewer'
import {
  fetchInvoicePdf,
  type SubscriptionInvoice,
} from '@/features/license/api'
import cn from '@/utils/cn'

const fmtDate = (d?: null | string) =>
  d
    ? new Date(d).toLocaleDateString(undefined, {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      })
    : '—'

const money = (cents: number, currency: string) =>
  new Intl.NumberFormat(undefined, {
    currency: currency.toUpperCase(),
    style: 'currency',
  }).format(cents / 100)

const fileNameOf = (v: SubscriptionInvoice) =>
  `Invoice-${(v.number ?? v.id).replace(/[^\w-]/g, '')}.pdf`

type Props = {
  invoices: SubscriptionInvoice[]
  isLoading: boolean
  isRefetching: boolean
  plan: string
  onReload: () => void
}

/** License page Invoices: the Stripe invoices in a DataTable; ⋮ → View (full-page viewer) or Download. */
export default function InvoicesTable({
  invoices,
  isLoading,
  isRefetching,
  plan,
  onReload,
}: Props) {
  const { t } = useLingui()
  const state = useDataTableState({})
  const [viewing, setViewing] = useState<null | {
    blob: Blob
    invoice: SubscriptionInvoice
  }>(null)
  const [viewUrl, setViewUrl] = useState<null | string>(null)

  useEffect(() => {
    if (!viewing) {
      setViewUrl(null)
      return
    }
    const url = URL.createObjectURL(viewing.blob)
    setViewUrl(url)
    return () => URL.revokeObjectURL(url)
  }, [viewing])

  const download = (blob: Blob, invoice: SubscriptionInvoice) => {
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = fileNameOf(invoice)
    document.body.append(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  const pdf = useMutation({
    mutationFn: async ({
      invoice,
    }: {
      action: 'download' | 'view'
      invoice: SubscriptionInvoice
    }) => fetchInvoicePdf(invoice.id),
    onError: async (err, { action, invoice }) => {
      const res = (err as AxiosError).response
      // An API without the invoice PDF endpoint (older server): use Stripe's own links instead. Download opens the
      // PDF link (Stripe sends it as a file); View opens the Stripe invoice page, since the viewer needs the file.
      const stripeLink = action === 'view' ? invoice.url : invoice.pdfUrl
      if ((res?.status === 404 || res?.status === 405) && stripeLink) {
        globalThis.open(stripeLink, '_blank', 'noopener,noreferrer')
        return
      }
      // The request asked for a blob, so an error body arrives as a Blob too.
      const body = res?.data
      let data: unknown = body
      if (body instanceof Blob) {
        try {
          data = JSON.parse(await body.text())
        } catch {
          data = null
        }
      }
      showToast({
        message: getV6ApiErrorMessage(
          data,
          t`The invoice could not be opened. Try again in a minute.`,
        ),
        variant: 'error',
      })
    },
    onSuccess: (blob, { action, invoice }) => {
      if (action === 'view') setViewing({ blob, invoice })
      else download(blob, invoice)
    },
  })

  const statusLabel = (status: string) =>
    status === 'paid'
      ? t`Paid`
      : status === 'void'
        ? t`Void`
        : status === 'uncollectible'
          ? t`Uncollectible`
          : t`Open`

  const columns = useMemo<Column[]>(
    () => [
      {
        enableSorting: false,
        id: 'number',
        label: t`Invoice`,
        size: 180,
        renderCell: (row) => {
          const invoice = row.invoice as SubscriptionInvoice
          return (
            <button
              className='pln-invoice-link'
              title={t`View invoice`}
              type='button'
              onClick={() => pdf.mutate({ action: 'view', invoice })}
            >
              {row.number as string}
            </button>
          )
        },
      },
      {
        enableSorting: false,
        id: 'date',
        label: t`Date`,
        size: 130,
        renderCell: (row) => fmtDate(row.date as string),
      },
      {
        enableSorting: false,
        id: 'description',
        label: t`Description`,
        size: 130,
        renderCell: () => plan,
      },
      {
        enableSorting: false,
        id: 'amount',
        label: t`Amount`,
        size: 120,
        renderCell: (row) =>
          money(row.amount as number, row.currency as string),
      },
      {
        enableSorting: false,
        id: 'status',
        label: t`Status`,
        size: 110,
        renderCell: (row) => {
          const paid = row.status === 'paid'
          return (
            <span className={cn('pln-tag', paid ? 'ok' : 'warn')}>
              {paid && <Icon name='lucide:check' />}
              {statusLabel(row.status as string)}
            </span>
          )
        },
      },
      {
        className: 'p-1',
        hideHeader: true,
        id: 'actions',
        isDisplayColumn: true,
        label: t`Actions`,
        size: 56,
        renderCell: (row) => {
          const invoice = row.invoice as SubscriptionInvoice
          return (
            <div className='flex items-center justify-center'>
              <IconButton
                aria-label={t`Download invoice`}
                color='gray'
                icon='lucide:download'
                size='md'
                title={t`Download`}
                variant='ghost'
                loading={
                  pdf.isPending && pdf.variables?.invoice.id === invoice.id
                }
                onClick={() => pdf.mutate({ action: 'download', invoice })}
              />
            </div>
          )
        },
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [plan, t, pdf.isPending, pdf.variables],
  )

  const rows = useMemo(
    () =>
      [
        {
          groupCount: invoices.length,
          groupId: 'all',
          groupKey: '',
          groupValue: '',
          items: invoices.map((v) => ({
            amount: v.amount,
            currency: v.currency,
            date: v.date,
            id: v.id,
            invoice: v,
            number: v.number ?? '—',
            status: v.status,
          })),
        },
      ] as unknown as ItemGroup[],
    [invoices],
  )

  const { table } = useDataTable({
    columns,
    enableRowSelection: false,
    rows,
    state,
  })

  return (
    <>
      <div className='pln-invoices'>
        <DataTable
          emptyDescription={t`Invoices appear here after each payment.`}
          emptyIcon='lucide:file-text'
          emptyTitle={t`No invoices yet`}
          isLoading={isLoading}
          isReLoading={isRefetching}
          table={table}
          hideActionBar
          hideExport
          hideFilters
          hideGrouping
          hideGroupItemCountOnHover
          hideReload
          hideSearch
          onReload={onReload}
        />
      </div>

      <Modal
        opened={Boolean(viewing)}
        fullScreen
        onClose={() => setViewing(null)}
      >
        {viewing && (
          <>
            <div className='flex shrink-0 items-center justify-between gap-3 border-b border-gray-4 px-5 py-3'>
              <div className='flex min-w-0 items-center gap-2'>
                <Icon
                  className='text-18 text-gray-10'
                  name='lucide:file-text'
                />
                <span className='truncate text-15 font-semibold text-gray-13'>
                  {t`Invoice`} {viewing.invoice.number ?? ''}
                </span>
              </div>
              <div className='flex items-center gap-1'>
                <IconButton
                  aria-label={t`Download`}
                  color='gray'
                  icon='lucide:download'
                  size='md'
                  variant='ghost'
                  onClick={() => download(viewing.blob, viewing.invoice)}
                />
                <IconButton
                  aria-label={t`Close`}
                  color='gray'
                  icon='lucide:x'
                  size='md'
                  variant='ghost'
                  onClick={() => setViewing(null)}
                />
              </div>
            </div>
            <div className='min-h-0 flex-1'>
              <DocumentPreviewViewer
                className='h-full min-h-full'
                fileBlob={viewing.blob}
                fileName={fileNameOf(viewing.invoice)}
                fileUrl={viewUrl}
                isLoading={!viewUrl}
                isPdf
              />
            </div>
          </>
        )}
      </Modal>
    </>
  )
}
