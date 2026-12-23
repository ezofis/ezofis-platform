import { useLingui } from '@lingui/react/macro'
import { useNavigate } from '@tanstack/react-router'
import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import workflowsApiV6 from '@/api/v6/workflows'
import sample1 from '@/assets/Sample Invoices/inv-1.pdf'
import sample1Img from '@/assets/Sample Invoices/inv-1.png'
import sample10 from '@/assets/Sample Invoices/inv-10.pdf'
import sample10Img from '@/assets/Sample Invoices/inv-10.png'
import sample2 from '@/assets/Sample Invoices/inv-2.pdf'
import sample2Img from '@/assets/Sample Invoices/inv-2.png'
import sample3 from '@/assets/Sample Invoices/inv-3.pdf'
import sample3Img from '@/assets/Sample Invoices/inv-3.png'
import sample4 from '@/assets/Sample Invoices/inv-4.pdf'
import sample4Img from '@/assets/Sample Invoices/inv-4.png'
import sample5 from '@/assets/Sample Invoices/inv-5.pdf'
import sample5Img from '@/assets/Sample Invoices/inv-5.png'
import sample6 from '@/assets/Sample Invoices/inv-6.pdf'
import sample6Img from '@/assets/Sample Invoices/inv-6.png'
import sample7 from '@/assets/Sample Invoices/inv-7.pdf'
import sample7Img from '@/assets/Sample Invoices/inv-7.png'
import sample8 from '@/assets/Sample Invoices/inv-8.pdf'
import sample8Img from '@/assets/Sample Invoices/inv-8.png'
import sample9 from '@/assets/Sample Invoices/inv-9.pdf'
import sample9Img from '@/assets/Sample Invoices/inv-9.png'
import ipNew1 from '@/assets/Sample Invoices/invoice-process/01_INV-NEW-0001.pdf'
import ipNew1Img from '@/assets/Sample Invoices/invoice-process/01_INV-NEW-0001.png'
import ipNew2 from '@/assets/Sample Invoices/invoice-process/02_INV-NEW-0002.pdf'
import ipNew2Img from '@/assets/Sample Invoices/invoice-process/02_INV-NEW-0002.png'
import ipNew3 from '@/assets/Sample Invoices/invoice-process/03_INV-NEW-0003.pdf'
import ipNew3Img from '@/assets/Sample Invoices/invoice-process/03_INV-NEW-0003.png'
import ipNew4 from '@/assets/Sample Invoices/invoice-process/04_INV-NEW-0004.pdf'
import ipNew4Img from '@/assets/Sample Invoices/invoice-process/04_INV-NEW-0004.png'
import ipDoc5 from '@/assets/Sample Invoices/invoice-process/05_DOC-NEW-0005.pdf'
import ipDoc5Img from '@/assets/Sample Invoices/invoice-process/05_DOC-NEW-0005.png'
import ipDoc6 from '@/assets/Sample Invoices/invoice-process/06_DOC-NEW-0006.pdf'
import ipDoc6Img from '@/assets/Sample Invoices/invoice-process/06_DOC-NEW-0006.png'
import ipInv1 from '@/assets/Sample Invoices/invoice-process/INV-2026-0001.pdf'
import ipInv1Img from '@/assets/Sample Invoices/invoice-process/INV-2026-0001.png'
import ipInv2 from '@/assets/Sample Invoices/invoice-process/INV-2026-0002.pdf'
import ipInv2Img from '@/assets/Sample Invoices/invoice-process/INV-2026-0002.png'
import ipInv3 from '@/assets/Sample Invoices/invoice-process/INV-2026-0003.pdf'
import ipInv3Img from '@/assets/Sample Invoices/invoice-process/INV-2026-0003.png'
import ipInv4 from '@/assets/Sample Invoices/invoice-process/INV-2026-0004.pdf'
import ipInv4Img from '@/assets/Sample Invoices/invoice-process/INV-2026-0004.png'
import showToast from '@/components/base/toast/showToast'
import AiBrandIcon from '@/components/common/AiBrandIcon'
import useSandboxStore from '@/features/sandbox/useSandboxStore'
import useTheme from '@/hooks/useTheme'
import { importPoWorkbook } from '@/pages/dashboard/workflows/accounts-payable/utils/poMasterTable'
import requestStore from '@/pages/requests/stores/useRequestStore'
import { useActiveTables } from '@/pages/settings/components/tables/tableNames'
import authUserStore from '@/stores/authUserStore'
import usePlaygroundStore from '@/stores/usePlaygroundStore'
import { isAdminRole } from '@/utils/sessionPermissions'
import Icon from '../../../../../../components/base/icon/Icon'
import {
  AnimateEntrancePop,
  AnimateFadeIn,
  AnimateSlideUp,
  AnimateStagger,
} from '../../../../../../components/common/animations'
import { checkPoFile, linkPoTable } from './linkPoTable'
import { loadDemoPoMaster } from './loadDemoPoMaster'
import PoImportModal from './PoImportModal'
import PoSourceNotice from './PoSourceNotice'
import { refreshSampleInvoiceDates } from './refreshSampleInvoiceDates'
import {
  checkPoMasterEmpty,
  type PoMasterPlace,
  refreshSamplePoMasterDate,
} from './refreshSamplePoMaster'
import {
  DOCUMENT_ACCEPT,
  IMAGE_ACCEPT,
  isImage,
  isPdf,
  isSupportedDocument,
  MAX_SIZE,
  PDF_ACCEPT,
} from './utils'

/** These sign-ins also see the Quick Try sample invoices in the App, not only in the sandbox. */
const QUICK_TRY_APP_EMAILS = new Set([
  'admin@ezofis.com',
  'pradeesh@muscatelectronics.com',
])

/** The "Invoice Process" workflow shows its own Quick Try samples; every other workflow keeps the default ones. */
const isInvoiceProcessWorkflow = (workflow: unknown): boolean => {
  const w = workflow as
    | null
    | undefined
    | { name?: unknown; settings?: { general?: { name?: unknown } } }
  const name = w?.name ?? w?.settings?.general?.name
  return (
    typeof name === 'string' && name.trim().toLowerCase() === 'invoice process'
  )
}

type SampleDocument = {
  description: string
  fileName: string
  icon: string
  label: string
  meaning: string
  tag: string
  tagColor: SampleTagColor
  thumbnail?: string
  url: string
}

type SampleTagColor = 'green' | 'orange' | 'red' | 'blue'

const TAG_COLOR_STYLES: Record<
  SampleTagColor,
  { badge: string; bar: string; tableLine: string; thumbBg: string }
> = {
  blue: {
    badge: 'bg-blue-2 text-blue-11 ring-1 ring-blue-4 border border-blue-3',
    bar: 'bg-blue-9',
    tableLine: 'bg-blue-4',
    thumbBg: 'bg-blue-2/30',
  },
  green: {
    badge: 'bg-green-2 text-green-11 ring-1 ring-green-4 border border-green-3',
    bar: 'bg-green-9',
    tableLine: 'bg-green-4',
    thumbBg: 'bg-green-2/30',
  },
  orange: {
    badge:
      'bg-orange-2 text-orange-11 ring-1 ring-orange-4 border border-orange-3',
    bar: 'bg-orange-9',
    tableLine: 'bg-orange-4',
    thumbBg: 'bg-orange-2/30',
  },
  red: {
    badge: 'bg-red-2 text-red-11 ring-1 ring-red-4 border border-red-3',
    bar: 'bg-red-9',
    tableLine: 'bg-red-4',
    thumbBg: 'bg-red-2/30',
  },
}

const SampleThumbnailPreview = ({
  doc,
  variant,
}: {
  doc: SampleDocument
  variant: 'compact' | 'expanded'
}) => {
  const { t } = useLingui()
  const colors = TAG_COLOR_STYLES[doc.tagColor]
  const isExpanded = variant === 'expanded'

  if (doc.thumbnail) {
    return (
      <img
        alt={isExpanded ? t`${doc.fileName} preview` : doc.fileName}
        className='size-full bg-surface object-contain object-center'
        src={doc.thumbnail}
        style={{ imageRendering: 'auto' }}
      />
    )
  }

  const displayLabel = doc.label.replace('invoice', 'inv-') + '.pdf'

  return (
    <div
      className={`flex size-full flex-col bg-surface transition-colors duration-300 select-none ${isExpanded ? 'p-3' : 'p-1.5'}`}
    >
      {/* Invoice Top Header */}
      <div
        className={`flex items-start justify-between border-b border-[var(--gray-3)] pb-1 ${isExpanded ? 'mb-2 pb-1.5' : 'mb-1'}`}
      >
        <div className='flex flex-col gap-0.5'>
          <div
            className={`font-poppins leading-none font-black text-[var(--gray-12)] ${isExpanded ? 'text-[11px]' : 'text-[7px]'}`}
          >
            {t`INVOICE`}
          </div>
          <div
            className={`font-mono leading-none text-[var(--gray-9)] ${isExpanded ? 'text-[7px]' : 'text-[5px]'}`}
          >
            #{displayLabel.toUpperCase().replace('.PDF', '')}
          </div>
        </div>
        {/* Vendor/Status Colored Accent Shape */}
        <div
          className={`flex items-center justify-center rounded ${colors.bar} ${isExpanded ? 'h-3.5 px-1.5' : 'h-2 w-3.5'}`}
        >
          {isExpanded && (
            <span className='text-[5px] font-bold tracking-wider text-white uppercase'>
              {doc.tag}
            </span>
          )}
        </div>
      </div>

      {/* Billing Address Mock Section */}
      <div
        className={`flex items-start justify-between gap-2 ${isExpanded ? 'mb-2' : 'mb-1'}`}
      >
        <div className='flex-1 space-y-0.5'>
          <div className='h-[3px] w-2/3 rounded bg-[var(--gray-5)]' />
          <div className='h-[2px] w-5/6 rounded bg-[var(--gray-3)]' />
          <div className='h-[2px] w-1/2 rounded bg-[var(--gray-3)]' />
        </div>
        <div className='flex flex-1 flex-col items-end space-y-0.5 text-right'>
          <div className='h-[3px] w-1/2 rounded bg-[var(--gray-4)]' />
          <div className='h-[2px] w-3/4 rounded bg-[var(--gray-3)]' />
        </div>
      </div>

      {/* Table Section */}
      <div className='flex flex-1 flex-col overflow-hidden rounded border border-[var(--gray-3)]'>
        {/* Table Header */}
        <div
          className={`flex items-center gap-1 border-b border-[var(--gray-3)] ${colors.thumbBg} px-1 py-0.5`}
        >
          <div className='h-[2px] flex-1 rounded-sm bg-[var(--gray-8)]' />
          <div className='h-[2px] w-2 rounded-sm bg-[var(--gray-8)]' />
          <div className='h-[2px] w-4 rounded-sm bg-[var(--gray-8)]' />
        </div>

        {/* Table Body Rows */}
        <div
          className={`flex-1 p-1 ${isExpanded ? 'space-y-1.5' : 'space-y-0.5'}`}
        >
          {/* Row 1 */}
          <div className='flex items-center gap-1'>
            <div className={`flex-1 rounded-sm ${colors.tableLine} h-[2px]`} />
            <div className='h-[2px] w-2 rounded-sm bg-[var(--gray-4)]' />
            <div className={`w-3 rounded-sm ${colors.tableLine} h-[2px]`} />
          </div>
          {/* Row 2 */}
          <div className='flex items-center gap-1'>
            <div
              className={`flex-1 rounded-sm ${colors.tableLine} h-[2px] opacity-80`}
            />
            <div className='h-[2px] w-2 rounded-sm bg-[var(--gray-3)]' />
            <div
              className={`w-3 rounded-sm ${colors.tableLine} h-[2px] opacity-80`}
            />
          </div>
          {/* Row 3 */}
          <div className='flex items-center gap-1'>
            <div className='h-[2px] flex-1 rounded-sm bg-[var(--gray-3)]' />
            <div className='h-[2px] w-2 rounded-sm bg-[var(--gray-3)]' />
            <div className='h-[2px] w-3 rounded-sm bg-[var(--gray-3)]' />
          </div>
          {/* Row 4 (Expanded only) */}
          {isExpanded && (
            <div className='flex items-center gap-1'>
              <div
                className={`flex-1 rounded-sm ${colors.tableLine} h-[2px] opacity-50`}
              />
              <div className='h-[2px] w-2 rounded-sm bg-[var(--gray-3)]' />
              <div
                className={`w-3 rounded-sm ${colors.tableLine} h-[2px] opacity-50`}
              />
            </div>
          )}
        </div>
      </div>

      {/* Summary / Total Block */}
      <div className='mt-1 flex items-center justify-between border-t border-[var(--gray-3)] pt-1'>
        {/* Stamp / Status indicator */}
        <div className='flex items-center gap-0.5'>
          <span
            className={`inline-block rounded-full ${isExpanded ? 'h-2 w-2' : 'h-1.5 w-1.5'} ${colors.bar}`}
          />
          {isExpanded && (
            <span
              className={`text-[5px] font-bold ${colors.badge.split(' ')[1]}`}
            >
              {doc.tag.toUpperCase()}
            </span>
          )}
        </div>

        {/* Grand Total */}
        <div className='flex items-center gap-1'>
          <div className='h-[2px] w-3 rounded-sm bg-[var(--gray-6)]' />
          <div
            className={`rounded-sm ${colors.bar} ${isExpanded ? 'h-2 w-6' : 'h-[3px] w-4'}`}
          />
        </div>
      </div>
    </div>
  )
}

const SampleThumbnail = ({
  colors,
  doc,
  isSelected,
}: {
  colors: (typeof TAG_COLOR_STYLES)[SampleTagColor]
  doc: SampleDocument
  isSelected?: boolean
}) => {
  const wrapperRef = useRef<HTMLDivElement | null>(null)
  const [showPortal, setShowPortal] = useState(false)
  const [portalPos, setPortalPos] = useState({ left: 0, top: 0 })

  const previewW = 320
  const previewH = 480

  const handleMouseEnter = () => {
    const el = wrapperRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    const vw = window.innerWidth
    const vh = window.innerHeight

    // Prefer showing to the right of the thumbnail so it doesn't block the cursor;
    // fall back to the left, then below/above centered if space is constrained.
    const rightLeft = rect.right + 12
    const leftLeft = rect.left - previewW - 12
    const centeredLeft = rect.left + rect.width / 2 - previewW / 2

    const topCentered = rect.top + rect.height / 2 - previewH / 2
    const top = Math.min(Math.max(8, topCentered), vh - previewH - 8)

    let left = rightLeft
    if (rightLeft + previewW > vw - 8) {
      if (leftLeft >= 8) left = leftLeft
      else left = Math.min(Math.max(8, centeredLeft), vw - previewW - 8)
    }

    setPortalPos({ left, top })
    setShowPortal(true)
  }

  const handleMouseLeave = () => setShowPortal(false)

  return (
    <div
      aria-hidden='true'
      className='group/thumb relative z-10 w-full hover:z-30'
      ref={wrapperRef}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
    >
      {/* Thumbnail image in card */}
      <div
        className={`relative flex h-[92px] w-full items-center justify-center rounded-t-lg border-b border-dashed border-[var(--gray-4)] px-2 py-2 ${colors.thumbBg} transition-colors duration-300`}
      >
        <div className='relative h-full w-[94%] overflow-hidden rounded border border-[var(--gray-3)] bg-surface shadow-sm transition-transform duration-300 group-hover/thumb:scale-[1.02]'>
          <SampleThumbnailPreview doc={doc} variant='compact' />
        </div>

        {/* Selected Tick Mark Overlay */}
        {isSelected && (
          <div className='absolute inset-0 z-20 flex items-center justify-center rounded-t-lg bg-green-9/10 backdrop-blur-[0.5px] transition-all duration-300'>
            <div className='animate-in fade-in zoom-in-75 flex size-6 items-center justify-center rounded-full bg-green-9 text-white shadow-lg duration-300'>
              <Icon className='size-4' name='tabler:check' />
            </div>
          </div>
        )}
      </div>

      {/* Mouseover: expanded clear view */}
      {/* Hover preview rendered in portal to escape parent stacking/overflow contexts */}
      {showPortal &&
        createPortal(
          <div
            className='pointer-events-none scale-100 shadow-2xl'
            style={{
              height: previewH,
              left: portalPos.left,
              position: 'fixed',
              top: portalPos.top,
              width: previewW,
              zIndex: 99999,
            }}
          >
            <div className='flex h-full flex-col overflow-hidden rounded-xl border border-[var(--gray-4)] bg-surface/95 p-2 shadow-2xl backdrop-blur-md'>
              <div className='min-h-0 flex-1 overflow-hidden rounded-lg border border-[var(--gray-3)] bg-surface shadow-inner'>
                <SampleThumbnailPreview doc={doc} variant='expanded' />
              </div>
              <div className='px-1 pt-2.5 pb-1'>
                <p className='text-[12px] leading-relaxed font-medium text-[var(--gray-12)]'>
                  {doc.meaning}
                </p>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </div>
  )
}

const SampleTagBadge = ({
  colors,
  doc,
}: {
  colors: (typeof TAG_COLOR_STYLES)[SampleTagColor]
  doc: SampleDocument
}) => {
  const badgeRef = useRef<HTMLSpanElement | null>(null)
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState({
    left: 0,
    placeAbove: true,
    top: 0,
  })

  const show = () => {
    const el = badgeRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    const width = 280
    const left = Math.min(
      Math.max(8, rect.left + rect.width / 2 - width / 2),
      window.innerWidth - width - 8,
    )
    const placeAbove = rect.top > 168
    setPos({
      left,
      placeAbove,
      top: placeAbove ? rect.top - 8 : rect.bottom + 8,
    })
    setOpen(true)
  }

  return (
    <>
      <span
        className={`shrink-0 rounded-full px-1.5 py-0.5 text-[8px] leading-tight font-semibold ring-1 transition-transform duration-200 ring-inset hover:scale-105 ${colors.badge}`}
        ref={badgeRef}
        onMouseEnter={show}
        onMouseLeave={() => setOpen(false)}
      >
        {doc.tag}
      </span>
      {open &&
        createPortal(
          <div
            className='animate-in fade-in zoom-in-95 pointer-events-none w-[280px] duration-200'
            style={{
              left: pos.left,
              position: 'fixed',
              top: pos.top,
              transform: pos.placeAbove ? 'translateY(-100%)' : undefined,
              zIndex: 100000,
            }}
          >
            <div className='rounded-xl border border-[var(--gray-3)] bg-surface p-3 shadow-2xl'>
              <p className='text-[12px] leading-relaxed font-medium text-[var(--gray-12)]'>
                {doc.meaning}
              </p>
            </div>
          </div>,
          document.body,
        )}
    </>
  )
}

const FileUpload = ({ onClose }: { onClose?: () => void }) => {
  const { t } = useLingui()
  // Sample invoices (Quick Try) are for practising in the sandbox. The App processes the customer's own invoices.
  const inSandbox = useSandboxStore(
    (state) => state.status?.environment === 'sandbox',
  )
  const userEmail = authUserStore((state) => state.session?.email)
  const showQuickTry =
    inSandbox ||
    QUICK_TRY_APP_EMAILS.has(
      String(userEmail ?? '')
        .trim()
        .toLowerCase(),
    )
  const rawWorkflow = requestStore((state) => state.rawWorkflowData)
  const workflowRefresh = requestStore((state) => state.workflowRefresh)

  const defaultSampleDocuments = useMemo<SampleDocument[]>(
    () => [
      {
        description: t`Perfect PO validation.`,
        fileName: 'INV-2026-6001',
        icon: 'tabler:file-invoice',
        label: 'invoice1',
        meaning: t`The invoice matches its purchase order. Supplier, amounts, and line items all agree, so this sample is a clean pass.`,
        tag: t`PO Verified`,
        tagColor: 'green',
        thumbnail: sample1Img,
        url: sample1,
      },
      {
        description: t`Complete document match.`,
        fileName: 'INV-2026-3101',
        icon: 'tabler:file-invoice',
        label: 'invoice2',
        meaning: t`Every invoice line matches the purchase order and the goods receipt. Nothing is missing, extra, or priced differently.`,
        tag: t`Fully Matched`,
        tagColor: 'green',
        thumbnail: sample2Img,
        url: sample2,
      },
      {
        description: t`Supplier details differ.`,
        fileName: 'INV-2026-3005',
        icon: 'tabler:file-invoice',
        label: 'invoice3',
        meaning: t`The supplier on the invoice is not the supplier on the purchase order. Check the vendor name, tax ID, or address before you approve.`,
        tag: t`Supplier Conflict`,
        tagColor: 'orange',
        thumbnail: sample3Img,
        url: sample3,
      },
      {
        description: t`Scanned handwritten bill.`,
        fileName: t`Handwritten Invoice`,
        icon: 'tabler:file-invoice',
        label: 'invoice4',
        meaning: t`This bill was written by hand and then scanned. The sample shows how the agent still reads the amounts and lines from the image.`,
        tag: t`Handwritten`,
        tagColor: 'blue',
        thumbnail: sample4Img,
        url: sample4,
      },
      {
        description: t`Pending delivery items.`,
        fileName: 'INV-2026-1001',
        icon: 'tabler:file-invoice',
        label: 'invoice5',
        meaning: t`Some billed items have not been delivered yet. The invoice quantity is waiting on a later shipment.`,
        tag: t`Backorder`,
        tagColor: 'orange',
        thumbnail: sample5Img,
        url: sample5,
      },
      {
        description: t`Vendor identity mismatch.`,
        fileName: 'INV-2026-3001',
        icon: 'tabler:file-invoice',
        label: 'invoice6',
        meaning: t`The vendor on the invoice cannot be confirmed against the known supplier record. The name or identity does not match.`,
        tag: t`Vendor Check`,
        tagColor: 'orange',
        thumbnail: sample6Img,
        url: sample6,
      },
      {
        description: t`Invoice value reduced.`,
        fileName: 'INV-2026-5001',
        icon: 'tabler:file-invoice',
        label: 'invoice7',
        meaning: t`The invoice total is lower than the purchase order. A price or quantity was billed for less than was agreed.`,
        tag: t`Undercharged`,
        tagColor: 'red',
        thumbnail: sample7Img,
        url: sample7,
      },
      {
        description: t`Multiple pricing differences.`,
        fileName: 'INV-2026-5004',
        icon: 'tabler:file-invoice',
        label: 'invoice8',
        meaning: t`More than one line price differs from the purchase order. Compare each line before you approve.`,
        tag: t`Price Variance`,
        tagColor: 'red',
        thumbnail: sample8Img,
        url: sample8,
      },
      {
        description: t`Quantity line discrepancy.`,
        fileName: 'INV-2026-1004',
        icon: 'tabler:file-invoice',
        label: 'invoice9',
        meaning: t`A quantity on the invoice does not match the purchase order or the receipt. One or more lines are short or over.`,
        tag: t`Line Variance`,
        tagColor: 'orange',
        thumbnail: sample9Img,
        url: sample9,
      },
      {
        description: t`Invoice exceeds PO value.`,
        fileName: 'INV-2026-5003',
        icon: 'tabler:file-invoice',
        label: 'invoice10',
        meaning: t`The invoice total is higher than the purchase order. The billed amount is above the agreed value.`,
        tag: t`Overcharged`,
        tagColor: 'red',
        thumbnail: sample10Img,
        url: sample10,
      },
    ],
    [t],
  )

  // Invoice Process samples: matches against its PO master (Invoice Process_MF), invoices whose PO is not in the
  // master, and two documents that are not invoices.
  const invoiceProcessSampleDocuments = useMemo<SampleDocument[]>(
    () => [
      {
        description: t`Perfect PO validation.`,
        fileName: 'INV-2026-0001',
        icon: 'tabler:file-invoice',
        label: 'invoice-process-1',
        meaning: t`The invoice matches PO 90001. Supplier, amount, and line items all agree, so this sample is a clean pass.`,
        tag: t`PO Verified`,
        tagColor: 'green',
        thumbnail: ipInv1Img,
        url: ipInv1,
      },
      {
        description: t`Complete document match.`,
        fileName: 'INV-2026-0002',
        icon: 'tabler:file-invoice',
        label: 'invoice-process-2',
        meaning: t`Every invoice line matches PO 90002. Nothing is missing, extra, or priced differently.`,
        tag: t`Fully Matched`,
        tagColor: 'green',
        thumbnail: ipInv2Img,
        url: ipInv2,
      },
      {
        description: t`Clean PO match.`,
        fileName: 'INV-2026-0003',
        icon: 'tabler:file-invoice',
        label: 'invoice-process-3',
        meaning: t`The invoice matches PO 90003: supplier, amount, and line items agree.`,
        tag: t`PO Verified`,
        tagColor: 'green',
        thumbnail: ipInv3Img,
        url: ipInv3,
      },
      {
        description: t`Clean PO match.`,
        fileName: 'INV-2026-0004',
        icon: 'tabler:file-invoice',
        label: 'invoice-process-4',
        meaning: t`The invoice matches PO 90004: supplier, amount, and line items agree.`,
        tag: t`PO Verified`,
        tagColor: 'green',
        thumbnail: ipInv4Img,
        url: ipInv4,
      },
      {
        description: t`New supplier invoice.`,
        fileName: 'INV-NEW-0001',
        icon: 'tabler:file-invoice',
        label: 'invoice-process-5',
        meaning: t`An invoice from Northvale Bearings for PO 92001. The agent checks it against the PO master.`,
        tag: t`New Invoice`,
        tagColor: 'blue',
        thumbnail: ipNew1Img,
        url: ipNew1,
      },
      {
        description: t`New supplier invoice.`,
        fileName: 'INV-NEW-0002',
        icon: 'tabler:file-invoice',
        label: 'invoice-process-6',
        meaning: t`An invoice from Silverbrook Metals for PO 92002. The agent checks it against the PO master.`,
        tag: t`New Invoice`,
        tagColor: 'blue',
        thumbnail: ipNew2Img,
        url: ipNew2,
      },
      {
        description: t`PO not in PO master.`,
        fileName: 'INV-NEW-0003',
        icon: 'tabler:file-invoice',
        label: 'invoice-process-7',
        meaning: t`The invoice quotes PO 98203, which is not in the PO master, so it cannot be matched and goes to review.`,
        tag: t`PO Not Found`,
        tagColor: 'red',
        thumbnail: ipNew3Img,
        url: ipNew3,
      },
      {
        description: t`PO not in PO master.`,
        fileName: 'INV-NEW-0004',
        icon: 'tabler:file-invoice',
        label: 'invoice-process-8',
        meaning: t`The invoice quotes PO 98204, which is not in the PO master, so it cannot be matched and goes to review.`,
        tag: t`PO Not Found`,
        tagColor: 'red',
        thumbnail: ipNew4Img,
        url: ipNew4,
      },
      {
        description: t`Delivery note, not an invoice.`,
        fileName: 'DOC-NEW-0005',
        icon: 'tabler:file-invoice',
        label: 'invoice-process-9',
        meaning: t`A delivery note has no invoice number or amounts. The agent marks it as a non-invoice for review.`,
        tag: t`Non-Invoice`,
        tagColor: 'orange',
        thumbnail: ipDoc5Img,
        url: ipDoc5,
      },
      {
        description: t`Packing list, not an invoice.`,
        fileName: 'DOC-NEW-0006',
        icon: 'tabler:file-invoice',
        label: 'invoice-process-10',
        meaning: t`A packing list has no invoice number or amounts. The agent marks it as a non-invoice for review.`,
        tag: t`Non-Invoice`,
        tagColor: 'orange',
        thumbnail: ipDoc6Img,
        url: ipDoc6,
      },
    ],
    [t],
  )

  const sampleDocuments = isInvoiceProcessWorkflow(rawWorkflow)
    ? invoiceProcessSampleDocuments
    : defaultSampleDocuments

  const capabilityCards = useMemo(
    () => [
      {
        color: 'text-[var(--orange-9)] bg-[var(--orange-2)]',
        icon: 'tabler:bolt',
        label: t`AI EXTRACTION`,
        sub: t`AI-powered extraction in seconds`,
        title: t`Instant Processing`,
      },
      {
        color: 'text-[var(--indigo-9)] bg-[var(--indigo-2)]',
        icon: 'tabler:sparkles',
        label: t`INTELLIGENCE`,
        sub: t`Link invoices to POs with precision.`,
        title: t`Smart PO Matching`,
      },
      {
        color: 'text-[var(--green-11)] bg-[var(--green-2)]',
        icon: 'tabler:clock',
        label: t`ANALYTICS`,
        sub: t`Insights into your liabilities.`,
        title: t`Payables Overview`,
      },
    ],
    [t],
  )

  const getUploadErrorMessage = (files: File[]): string => {
    const tooLarge = files.some((f) => f.size > MAX_SIZE)
    if (tooLarge) return t`File is too large. Max size is 50MB.`
    const invalidType = files.some((f) => !isSupportedDocument(f))
    if (invalidType)
      return t`Invalid file type. Please upload a supported document.`
    return t`No valid files selected.`
  }

  const invoiceInputRef = useRef<HTMLInputElement>(null)
  const [isDragOver, setIsDragOver] = useState(false)

  // The PO master has no entries yet (e.g. setup finished without importing it): the form to open to import or add them.
  const navigate = useNavigate()
  const closeNewRequest = requestStore((state) => state.closeNewRequest)
  const [emptyPoMaster, setEmptyPoMaster] = useState<null | PoMasterPlace>(null)
  const [isOpeningPoMaster, setIsOpeningPoMaster] = useState(false)
  // Nothing linked (setup's "Skip for now"): the PO table is made and chosen on the AP agent step from here. Saving a
  // workflow is for admins.
  const canLinkPo = isAdminRole(authUserStore((state) => state.session?.role))
  const linkPo = async (newName?: string) => {
    if (!rawWorkflow?.id) return null
    const linked = await linkPoTable(String(rawWorkflow.id), newName)
    if (linked.error !== undefined) {
      showToast({ message: linked.error, variant: 'error' })
      return null
    }
    const workflow = { ...rawWorkflow, workflowJson: linked.workflowJson }
    requestStore.getState().setRawWorkflowData(workflow)
    return { tableId: linked.tableId, workflow }
  }
  // The PO file is collected in a popup over this page: the table is made, linked and filled, then invoices upload.
  const [isPoImportOpen, setIsPoImportOpen] = useState(false)
  const activeTables = useActiveTables(
    isPoImportOpen && !emptyPoMaster?.tableId,
  )
  const importPoFile = async (
    file: File,
    newName?: string,
  ): Promise<string> => {
    if (!emptyPoMaster) return ''
    let tableId = emptyPoMaster.tableId
    let workflow = rawWorkflow
    if (!tableId) {
      const invalid = await checkPoFile(file)
      if (invalid) return invalid
      const linked = await linkPo(newName)
      // linkPo has already said why.
      if (!linked) return t`The PO table could not be set up.`
      tableId = linked.tableId
      workflow = linked.workflow
    }
    try {
      const count = await importPoWorkbook(tableId, file, 'APPEND')
      const master = await checkPoMasterEmpty(workflow)
      setEmptyPoMaster(master?.isEmpty ? master : null)
      showToast({
        message: t`${count} purchase orders imported.`,
        variant: 'success',
      })
      return ''
    } catch (error) {
      // The table is linked by now: show it as empty, so the next try imports into it.
      setEmptyPoMaster({ tableId })
      return error instanceof Error
        ? error.message
        : t`Could not import the file.`
    }
  }
  // Sandbox: the demo PO data can be added here, then invoices and Quick Try work.
  const [isLoadingDemoPo, setIsLoadingDemoPo] = useState(false)
  const addDemoPoData = async () => {
    if (!emptyPoMaster || isLoadingDemoPo) return
    setIsLoadingDemoPo(true)
    let place = emptyPoMaster
    let workflow = rawWorkflow
    if (place.isMissing) {
      const linked = await linkPo()
      if (!linked) {
        setIsLoadingDemoPo(false)
        return
      }
      place = { tableId: linked.tableId }
      workflow = linked.workflow
      setEmptyPoMaster(place)
    }
    // A table reused from an earlier run may already have its entries.
    let master = await checkPoMasterEmpty(workflow)
    if (!master || master.isEmpty) {
      const error = await loadDemoPoMaster(place)
      if (error) {
        setIsLoadingDemoPo(false)
        showToast({ message: error, variant: 'error' })
        return
      }
      // The import runs in the background (Hangfire → data import): wait for the first entries, up to ~30 s.
      master = await checkPoMasterEmpty(workflow)
      for (let i = 0; i < 15 && master?.isEmpty; i++) {
        await new Promise((resolve) => setTimeout(resolve, 2000))
        master = await checkPoMasterEmpty(workflow)
      }
    }
    setIsLoadingDemoPo(false)
    setEmptyPoMaster(master?.isEmpty ? master : null)
    showToast({
      message: master?.isEmpty
        ? t`Demo PO data is being added. Try again in a moment.`
        : t`Demo PO data added. You can now try the sample invoices.`,
      variant: master?.isEmpty ? 'warning' : 'success',
    })
  }
  const goToPoMaster = async () => {
    if (!emptyPoMaster || isOpeningPoMaster) return
    if (emptyPoMaster.isMissing) {
      // QuickBooks is connected on the workflow's AP agent step.
      if (!rawWorkflow?.id) return
      setIsOpeningPoMaster(true)
      await navigate({
        params: { workflowId: String(rawWorkflow.id) },
        to: '/workflow-builder/$workflowId',
      })
      closeNewRequest()
      return
    }
    if (emptyPoMaster.tableId) {
      setIsPoImportOpen(true)
      return
    }
    const { formId } = emptyPoMaster
    if (!formId) return
    setIsOpeningPoMaster(true)
    // Stay on this page (button spinning) until the entries page is open: closing the upload page first showed the
    // empty request list in between.
    await navigate({
      params: { formId },
      to: '/forms/$formId/entries',
    })
    closeNewRequest()
  }
  // Checked as soon as a new invoice is started, not only when a file is dropped: with no PO master entries there is
  // nothing to match invoices against, so the message and the way to the entries page show straight away.
  const rawWorkflowId = rawWorkflow?.id
  useEffect(() => {
    if (!rawWorkflowId) return
    let cancelled = false
    void checkPoMasterEmpty(rawWorkflow).then((master) => {
      if (!cancelled) setEmptyPoMaster(master?.isEmpty ? master : null)
    })
    return () => {
      cancelled = true
    }
    // Once per workflow: later changes to the workflow object do not need another check.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rawWorkflowId])

  // Flow State
  const [uploadStatus, setUploadStatus] = useState<
    'idle' | 'uploading' | 'success' | 'error'
  >('idle')
  const [selectedSampleName, setSelectedSampleName] = useState<string | null>(
    null,
  )
  const [uploadProgressText, setUploadProgressText] = useState<{
    current: number
    fileName: string
    total: number
  } | null>(null)

  const resetInput = (ref: React.RefObject<HTMLInputElement | null>) => {
    if (ref.current) ref.current.value = ''
  }

  const startWorkflowInstance = async (file: File) => {
    const formData = new FormData()
    formData.append('file', file)
    formData.append('context', '')
    formData.append('envType', 'trial')

    const parsedWorkflowJson =
      typeof rawWorkflow?.workflowJson === 'string'
        ? JSON.parse(rawWorkflow.workflowJson)
        : rawWorkflow?.workflowJson ||
          (typeof rawWorkflow?.flowJson === 'string'
            ? JSON.parse(rawWorkflow.flowJson)
            : rawWorkflow?.flowJson || rawWorkflow)

    console.group('🚀 [Accounts Payable] Creating New Request')
    console.log('📋 Workflow ID:', rawWorkflow?.id)
    console.log('📌 Workflow Name:', rawWorkflow?.name)
    console.log('⚙️ Workflow JSON:', parsedWorkflowJson)
    console.log('📁 File Info:', {
      fileName: file.name,
      fileSize: `${(file.size / 1024 / 1024).toFixed(2)} MB`,
      fileType: file.type,
      lastModified: new Date(file.lastModified).toISOString(),
    })
    console.log('📦 Form Data Parameters:', {
      context: '',
      envType: 'trial',
      formId: rawWorkflow?.formId || rawWorkflow?.wFormId,
      repositoryId: rawWorkflow?.repositoryId,
    })
    console.groupEnd()

    const { data, error } = await workflowsApiV6.startWorkflow(
      rawWorkflow?.id,
      formData,
    )

    if (error) {
      console.error('❌ [Accounts Payable] Workflow Creation Error:', error)
      throw new Error(String(error))
    }

    if (!data) {
      throw new Error(t`Workflow started but did not return any data.`)
    }

    const parsedData = typeof data === 'string' ? JSON.parse(data) : data
    const processId = parsedData?.instanceId
    const transactionId = parsedData?.startPayload?.transactionId
    const apAgentJobId = parsedData?.apAgentJobId

    if (!processId && !apAgentJobId) {
      throw new Error(
        t`Workflow started but did not return a valid instanceId or apAgentJobId.`,
      )
    }

    console.group(
      `⚡ [Accounts Payable] Request Created Successfully (${file.name})`,
    )
    console.log('🔑 Instance ID:', processId)
    console.log('🤖 AP Agent Job ID:', apAgentJobId)
    console.log('💳 Transaction ID:', transactionId)
    console.log('📥 Full API Response Payload:', parsedData)
    console.log('⚙️ Associated Workflow JSON:', parsedWorkflowJson)
    console.groupEnd()

    usePlaygroundStore.getState().setContext({
      actionName: 'Accounts Payable New Request Created',
      apiEndpoint: `/api/v6/workflows/${rawWorkflow?.id}/start`,
      apiPath: `/api/v6/workflows/${rawWorkflow?.id}/start`,
      description: `Accounts Payable request created for file "${file.name}" with Instance ID: ${processId || apAgentJobId}`,
      method: 'POST',
      requestPayload: {
        context: '',
        envType: 'trial',
        file: { name: file.name, size: file.size, type: file.type },
        workflowId: rawWorkflow?.id,
        workflowJson: parsedWorkflowJson,
      },
      responsePayload: parsedData,
    })

    return { apAgentJobId, processId, transactionId }
  }

  const fetchWorkflowStageDetails = async (
    processId: string,
    transactionId: string,
  ) => {
    try {
      const inboxRes = await workflowsApiV6.getInboxList(
        String(rawWorkflow?.id),
        1,
        10,
        processId,
        transactionId,
      )
      const items = (inboxRes.data?.items || []) as Array<{
        formEntryId?: string | number
        id?: string | number
        processId?: string | number
        referenceNumber?: string
        requestNo?: string
        stage?: string
        workflowInstanceId?: string | number
      }>
      const foundItem =
        items.find((i) => {
          const id = i.workflowInstanceId || i.processId || i.id
          return String(id) === String(processId)
        }) || items[0]

      if (foundItem) {
        const referenceNumber =
          foundItem.referenceNumber == null
            ? ''
            : String(foundItem.referenceNumber).trim()
        const formEntryId = foundItem.formEntryId
        return {
          requestNo:
            referenceNumber ||
            (formEntryId !== undefined &&
            formEntryId !== null &&
            formEntryId !== ''
              ? `REQ-${formEntryId}`
              : '') ||
            `REQ-${processId.substring(0, 8).toUpperCase()}` ||
            foundItem.requestNo ||
            t`New Request`,
          stage: foundItem.stage || t`Start`,
        }
      }
    } catch (err) {
      console.error('Error fetching specific request from V6 inbox:', err)
    }
    return {
      requestNo: `REQ-${processId.substring(0, 8).toUpperCase()}`,
      stage: t`Start`,
    }
  }

  const handleInvoiceFiles = async (
    fileList: FileList | File[] | null,
    isSample = false,
  ) => {
    // No PO master entries: nothing can be uploaded until they are added (the message above the upload area says so).
    if (emptyPoMaster) {
      resetInput(invoiceInputRef)
      return
    }
    const files = Array.from(fileList ?? [])
    const validFiles = files.filter(
      (f) => isSupportedDocument(f) && f.size <= MAX_SIZE,
    )

    console.log('Files selected:', files)
    console.log('Valid files:', validFiles)
    console.log('Raw Workflow:', rawWorkflow)

    if (!validFiles.length && files.length > 0) {
      showToast({
        message: getUploadErrorMessage(files),
        variant: 'error',
      })
      resetInput(invoiceInputRef)
      return
    }

    if (!validFiles.length) {
      resetInput(invoiceInputRef)
      return
    }

    if (!rawWorkflow?.id) {
      console.error('Missing workflow ID in rawWorkflow:', rawWorkflow)
      showToast({
        message: t`Workflow ID is missing. Cannot start workflow.`,
        variant: 'error',
      })
      return
    }

    if (!isSample) {
      setSelectedSampleName(null)
    }

    let filesToProcess = validFiles
    if (validFiles.length > 5) {
      showToast({
        message: t`A maximum of 5 files can be processed at once. Only the first 5 will be processed.`,
        variant: 'warning',
      })
      filesToProcess = validFiles.slice(0, 5)
    }

    setUploadStatus('uploading')

    // Invoices are matched to purchase orders: with no PO master entries there is nothing to match against, so say what
    // to configure and point to the PO master page instead of processing. A failed check never blocks the upload.
    const poMaster = await checkPoMasterEmpty(rawWorkflow)
    if (poMaster?.isEmpty) {
      setUploadStatus('idle')
      setSelectedSampleName(null)
      setEmptyPoMaster(poMaster)
      resetInput(invoiceInputRef)
      return
    }
    setEmptyPoMaster(null)

    let lastStubItem: {
      _localFileName: string
      _localFileType: string
      _localFileUrl: string
      apAgentJobId: string | number | null
      createdAt: string
      documentNumber: string
      id: string
      isProcessing: boolean
      processId: string
      reqNo: string
      requestNo: string
      stage: string
      stageType: string
      transactionId: string | null
      vendor: string
    } | null = null
    let selectedWorkflowStub: {
      flowJson: string
      formJson: string
      id: number | string | undefined
      name: string
      wFormId: number | string
    } | null = null

    try {
      for (let i = 0; i < filesToProcess.length; i++) {
        const file = filesToProcess[i]
        setUploadProgressText({
          current: i + 1,
          fileName: file.name,
          total: filesToProcess.length,
        })

        const { apAgentJobId, processId, transactionId } =
          await startWorkflowInstance(file)

        const isJobBased = !!apAgentJobId
        const resolvedProcessId = processId || `job-${apAgentJobId}`
        const resolvedTransactionId = transactionId || null

        let requestNo = t`New Request`
        let stage = isJobBased ? t`Initiating...` : t`Start`

        if (transactionId && processId) {
          const details = await fetchWorkflowStageDetails(
            processId,
            transactionId,
          )
          requestNo = details.requestNo
          stage = details.stage
        }

        const localUrl = URL.createObjectURL(file)
        const startTime = new Date().toISOString()

        // Add to background processing
        requestStore.getState().addProcessingProcess({
          apAgentJobId: apAgentJobId || null,
          id: resolvedProcessId,
          name: file.name,
          processId: resolvedProcessId,
          repositoryId: rawWorkflow?.repositoryId,
          requestNo,
          stage,
          startTime,
          transactionId: resolvedTransactionId,
          workflowId: rawWorkflow?.id,
        })

        const wFormId =
          rawWorkflow?.formId ??
          rawWorkflow?.wFormId ??
          rawWorkflow?.settings?.general?.initiateUsing?.formId ??
          ''
        selectedWorkflowStub = {
          flowJson:
            typeof rawWorkflow?.flowJson === 'string'
              ? rawWorkflow.flowJson
              : JSON.stringify(rawWorkflow?.flowJson || {}),
          formJson:
            typeof rawWorkflow?.formJson === 'string'
              ? rawWorkflow.formJson
              : JSON.stringify(rawWorkflow?.formJson || ''),
          id: rawWorkflow?.id,
          name:
            rawWorkflow?.name ??
            rawWorkflow?.settings?.general?.name ??
            t`Workflow`,
          wFormId: wFormId || '',
        }

        lastStubItem = {
          _localFileName: file.name,
          _localFileType: file.type,
          _localFileUrl: localUrl,
          apAgentJobId: apAgentJobId || null,
          createdAt: startTime,
          documentNumber: t`Analyzing Invoice...`,
          id: resolvedProcessId,
          isProcessing: true,
          processId: resolvedProcessId,
          reqNo: requestNo,
          requestNo: requestNo,
          stage: stage,
          stageType: 'AP_AGENT',
          transactionId: resolvedTransactionId,
          vendor: t`Analyzing Supplier...`,
        }
      }

      setUploadStatus('success')
      setUploadProgressText(null)

      // Transition straight to detail overview for the last created request
      if (lastStubItem && selectedWorkflowStub) {
        requestStore
          .getState()
          .openRequest(
            lastStubItem,
            selectedWorkflowStub,
            'Overview',
            undefined,
            {
              isAutoOpened: true,
            },
          )
      }

      // Trigger list refresh
      workflowRefresh()

      // Close the upload sheet immediately
      if (onClose) onClose()
    } catch (error) {
      const err = error as Error
      console.error('Workflow start error:', err)
      setUploadStatus('error')
      setUploadProgressText(null)
      setSelectedSampleName(null)
      showToast({
        message: err.message || t`Error starting workflow`,
        variant: 'error',
      })
    }
    resetInput(invoiceInputRef)
  }

  const handleSampleSelect = async (doc: SampleDocument) => {
    try {
      setSelectedSampleName(doc.fileName)
      setUploadStatus('uploading')
      const response = await fetch(doc.url)
      const blob = await response.blob()
      // Samples have fixed printed dates; put current ones on the file so
      // new sample tickets are not "Overdue". Falls back to the original.
      const file =
        (await refreshSampleInvoiceDates(
          await blob.arrayBuffer(),
          doc.fileName,
        )) ?? new File([blob], doc.fileName, { type: 'application/pdf' })
      // Samples with no printed PO date take it from PO Master: keep that
      // entry's PO date 30 days before the new invoice date. Never blocks.
      await refreshSamplePoMasterDate(rawWorkflow, doc.fileName)

      setUploadStatus('idle')
      handleInvoiceFiles([file], true)
    } catch (error) {
      console.error('Failed to load sample document', error)
      setSelectedSampleName(null)
      setUploadStatus('idle')
      showToast({
        message: t`Failed to load sample document.`,
        variant: 'error',
      })
    }
  }

  // Step 1: Upload (Premium Centered UI)
  return (
    <AnimateFadeIn className='flex h-full flex-col items-center overflow-y-auto bg-surface-muted px-4 py-4 sm:px-6 lg:px-8'>
      <div className='my-auto flex w-full max-w-5xl flex-col items-center gap-5'>
        {/* Header Section */}
        <AnimateSlideUp className='space-y-1 text-center'>
          <h1 className='text-2xl font-bold tracking-tight text-[var(--gray-13)]'>
            {t`Intelligent`}{' '}
            <span className='text-[var(--primary-9)]'>{t`AP Agent`}</span>
          </h1>
          <p className='mx-auto max-w-xl text-sm font-medium text-[var(--gray-10)]'>
            {t`Streamline your Accounts Payable. Automatically process invoices, match Purchase Orders, and gain complete visibility.`}
          </p>
        </AnimateSlideUp>

        {emptyPoMaster && (
          <AnimateSlideUp className='w-full max-w-3xl'>
            <PoSourceNotice
              canLink={canLinkPo}
              inSandbox={inSandbox}
              isLoadingDemo={isLoadingDemoPo}
              isMissing={Boolean(emptyPoMaster.isMissing)}
              isOpening={isOpeningPoMaster}
              onDemoData={() => void addDemoPoData()}
              onOpen={() => void goToPoMaster()}
              onSetUpTable={() => setIsPoImportOpen(true)}
            />
          </AnimateSlideUp>
        )}

        <PoImportModal
          opened={isPoImportOpen}
          tables={emptyPoMaster?.tableId ? [] : activeTables}
          onClose={() => setIsPoImportOpen(false)}
          onImport={importPoFile}
        />

        {/* Upload Zone */}
        <AnimateSlideUp className='relative z-10 w-full max-w-3xl' delay={0.1}>
          <div className='group relative overflow-hidden rounded-xl border border-[var(--gray-3)] bg-surface p-2 shadow-sm transition-all duration-500 hover:shadow-md'>
            <div className='pointer-events-none absolute inset-0 z-0 overflow-hidden rounded-xl opacity-0 transition-opacity duration-700 group-hover:opacity-100'>
              <div className='absolute inset-0 h-1/2 w-full animate-[scan_3s_linear_infinite] bg-gradient-to-b from-transparent via-[var(--primary-2)]/20 to-transparent' />
            </div>

            <button
              aria-label={t`Upload invoice`}
              disabled={Boolean(emptyPoMaster)}
              type='button'
              className={[
                'relative z-10 flex min-h-[140px] w-full cursor-pointer flex-col items-center justify-center gap-3 rounded-lg border-2 border-dashed border-[var(--primary-4)] px-8 py-6 text-center transition-all duration-500 ease-out sm:min-h-[128px]',
                isDragOver
                  ? 'scale-[0.99] border-[var(--primary-6)] bg-[var(--primary-1)]'
                  : 'bg-surface hover:border-[var(--primary-5)] hover:bg-[var(--primary-1)]/30',
                uploadStatus === 'uploading'
                  ? 'pointer-events-none opacity-60'
                  : '',
                emptyPoMaster
                  ? 'pointer-events-none cursor-not-allowed opacity-50'
                  : '',
              ].join(' ')}
              onClick={() => invoiceInputRef.current?.click()}
              onDragLeave={() => setIsDragOver(false)}
              onDragOver={(e) => {
                e.preventDefault()
                setIsDragOver(true)
              }}
              onDrop={(e) => {
                e.preventDefault()
                setIsDragOver(false)
                handleInvoiceFiles(e.dataTransfer.files)
              }}
            >
              {uploadStatus === 'uploading' ? (
                <div className='flex flex-col items-center gap-3 py-2'>
                  <div className='flex size-14 items-center justify-center rounded-full bg-[var(--primary-1)]'>
                    <Icon
                      className='size-7 animate-spin text-[var(--primary-9)]'
                      name='tabler:loader-2'
                    />
                  </div>
                  <div className='text-center'>
                    <h2 className='text-base font-bold text-[var(--gray-13)]'>
                      {uploadProgressText
                        ? t`Uploading & Processing (${uploadProgressText.current}/${uploadProgressText.total})...`
                        : t`Uploading & Processing...`}
                    </h2>
                    <p
                      className='mt-1 max-w-[280px] truncate text-xs font-semibold text-[var(--gray-10)]'
                      title={uploadProgressText?.fileName}
                    >
                      {uploadProgressText
                        ? t`Processing "${uploadProgressText.fileName}"`
                        : t`Please wait while we process your document`}
                    </p>
                  </div>
                </div>
              ) : (
                <AnimateStagger className='flex flex-col items-center gap-3'>
                  <div className='flex size-14 items-center justify-center rounded-2xl bg-[var(--primary-1)] shadow-sm transition-all duration-500 group-hover:scale-105'>
                    <Icon
                      className='size-7 text-[var(--primary-9)]'
                      name='tabler:cloud-upload'
                    />
                  </div>
                  <div className='text-center'>
                    <h2 className='text-base font-medium tracking-tight text-[var(--gray-13)]'>
                      {t`Drop your file here, or`}{' '}
                      <span className='text-[var(--primary-9)]'>{t`browse`}</span>
                    </h2>
                    <p className='text-xs font-medium text-[var(--gray-9)]'>
                      {t`Supports PDF, Word, Excel, PowerPoint, Images & Documents · Max 50 MB`}
                    </p>
                  </div>
                </AnimateStagger>
              )}

              <input
                accept={DOCUMENT_ACCEPT}
                className='hidden'
                disabled={Boolean(emptyPoMaster)}
                ref={invoiceInputRef}
                type='file'
                multiple
                onChange={(e) => handleInvoiceFiles(e.target.files)}
              />
            </button>
          </div>
        </AnimateSlideUp>

        {/* Quick Try — narrow sample cards (sandbox, plus the sign-ins in QUICK_TRY_APP_EMAILS) */}
        {showQuickTry && (
          <AnimateSlideUp
            className='relative z-20 w-full max-w-4xl'
            delay={0.15}
          >
            <div className='space-y-3'>
              <div className='flex items-center gap-3 px-2'>
                <div className='flex-1 border-t border-dashed border-[var(--gray-5)]' />
                <p className='shrink-0 text-center text-[10px] tracking-wide text-[var(--gray-9)]'>
                  <span className='font-bold uppercase'>{t`Quick Try`}</span>
                  <span className='mx-1.5 text-[var(--gray-6)]'>·</span>
                  <span className='font-medium text-[var(--gray-10)]'>
                    {emptyPoMaster?.isMissing
                      ? t`Link a PO table or QuickBooks to try the sample invoices.`
                      : emptyPoMaster
                        ? t`Sample invoices match the demo PO data. Add it above to try them.`
                        : t`Click any preview to process`}
                  </span>
                </p>
                <div className='flex-1 border-t border-dashed border-[var(--gray-5)]' />
              </div>

              <div className='custom-scrollbar flex flex-wrap justify-center gap-2.5 overflow-visible pt-4 pb-1'>
                {sampleDocuments.map((doc) => {
                  const colors = TAG_COLOR_STYLES[doc.tagColor]
                  const displayLabel =
                    doc.label.replace('invoice', 'inv-') + '.pdf'
                  const isSelected = selectedSampleName === doc.fileName
                  return (
                    <button
                      disabled={uploadStatus === 'uploading'}
                      key={doc.fileName}
                      type='button'
                      className={`group/card relative z-10 flex w-[156px] shrink-0 flex-col overflow-visible rounded-lg border bg-surface text-left shadow-sm transition-all duration-300 hover:z-50 ${
                        isSelected
                          ? 'scale-[1.02] border-green-8 ring-2 ring-green-3 ring-offset-0'
                          : 'border-[var(--gray-3)] hover:-translate-y-1.5 hover:scale-[1.02] hover:border-[var(--primary-6)] hover:shadow-md active:translate-y-0 active:scale-98'
                      } disabled:cursor-not-allowed disabled:opacity-50`}
                      onClick={() => handleSampleSelect(doc)}
                    >
                      <SampleThumbnail
                        colors={colors}
                        doc={doc}
                        isSelected={isSelected}
                      />

                      <div className='flex flex-col gap-0.5 border-t border-[var(--gray-3)] px-2 py-1.5'>
                        <div className='flex items-center justify-between gap-1'>
                          <span
                            className='truncate text-[10px] font-bold tracking-tight text-[var(--gray-13)]'
                            title={doc.fileName}
                          >
                            {displayLabel}
                          </span>
                          <SampleTagBadge colors={colors} doc={doc} />
                        </div>
                        <p className='mt-0.5 line-clamp-1 text-[9px] leading-snug font-medium text-[var(--gray-10)]'>
                          {doc.description}
                        </p>
                      </div>
                    </button>
                  )
                })}
              </div>
            </div>
          </AnimateSlideUp>
        )}

        {/* Bottom Capabilities - Kept from original but repositioned */}
        <div className='mx-auto grid w-full max-w-[900px] grid-cols-1 gap-4 md:grid-cols-3'>
          {capabilityCards.map((item, idx) => (
            <AnimateEntrancePop delay={0.4 + idx * 0.1} key={item.title}>
              <div className='group flex h-full flex-col gap-2 rounded-xl border border-[var(--gray-3)] bg-surface p-5 shadow-sm transition-all duration-300 hover:shadow-md'>
                <span className='truncate text-[9px] font-bold tracking-wider text-[var(--gray-10)] uppercase'>
                  {item.label}
                </span>
                <div className='mt-1 flex items-center gap-3.5'>
                  <div
                    className={`flex size-10 items-center justify-center rounded-lg shadow-sm ${item.color} transition-transform duration-300 group-hover:scale-105`}
                  >
                    {item.icon === 'tabler:sparkles' ? (
                      <AiBrandIcon
                        className='size-5 transition-transform duration-300 group-hover:rotate-6'
                        variant='outline-purple'
                      />
                    ) : (
                      <Icon
                        className='size-5 transition-transform duration-300 group-hover:rotate-6'
                        name={item.icon}
                      />
                    )}
                  </div>
                  <div className='min-w-0 flex-1'>
                    <h4 className='truncate text-13/4.5 font-semibold text-[var(--gray-13)] transition-colors group-hover:text-purple-7'>
                      {item.title}
                    </h4>
                    <p className='mt-0.5 truncate text-11/4 text-[var(--gray-10)]'>
                      {item.sub}
                    </p>
                  </div>
                </div>
              </div>
            </AnimateEntrancePop>
          ))}
        </div>
      </div>

      {/* Custom Scan Animation Style */}
      <style>{`
                @keyframes scan {
                    0% { transform: translateY(-100%); }
                    100% { transform: translateY(200%); }
                }
            `}</style>
    </AnimateFadeIn>
  )
}

export default FileUpload
