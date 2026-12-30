import { t as staticT } from '@lingui/macro'
import { useLingui } from '@lingui/react/macro'
import dayjs from 'dayjs'
import {
  Briefcase,
  Calendar,
  CreditCard,
  FileText,
  HistoryIcon,
  Layers,
  ListFilter,
  MessageCircle,
  PackageCheck,
  PackageX,
  Paperclip,
  Store,
  Wallet,
  Wand2,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ApiPlaygroundContext } from '@/components/playground/ApiPlayground'
import fileApi, { type RequestFileContext } from '@/api/file/file'
import Icon from '@/components/base/icon/Icon'
import InputDate from '@/components/base/inputs/InputDate'
import InputSelect from '@/components/base/inputs/InputSelect'
import showToast from '@/components/base/toast/showToast'
import AiBrandIcon from '@/components/common/AiBrandIcon'
import DocumentPreviewViewer from '@/components/common/document-preview/DocumentPreviewViewer'
import PhonePaneTabs, {
  type PhonePane,
} from '@/components/common/PhonePaneTabs'
import SkeletonDocumentPreview from '@/components/common/skeletons/SkeletonDocumentPreview'
import useIsViewOnly from '@/features/sandbox/useIsViewOnly'
import { getFieldSearchVariantStrings } from '@/pages/folders/utils/fieldPdfSearch'
import { isKanbanMissingMatch } from '@/pages/requests/helpers/kanbanBoard'
import { useAttachments } from '@/pages/requests/hooks/useAttachments'
import { useComments } from '@/pages/requests/hooks/useComments'
import '@react-pdf-viewer/core/lib/styles/index.css'
import { useStableRequestKey } from '@/pages/requests/hooks/useStableRequestKey'
import '@react-pdf-viewer/search/lib/styles/index.css'
import requestStore from '@/pages/requests/stores/useRequestStore'
import {
  loadAppliedSuggestions,
  loadAppliedValues,
  saveAppliedSuggestions,
  saveAppliedValues,
} from '@/pages/requests/utils/appliedSuggestions'
import { isAwaitingExtraction } from '@/pages/requests/utils/awaitingExtraction'
import { resolveDaysUntilDue } from '@/pages/requests/utils/dueDays'
import { extractDueDate as extractInboxDueDate } from '@/pages/requests/utils/inboxItemDisplay'
import { isPreviewPending } from '@/pages/requests/utils/isPreviewPending'
import { supplierCardStatus } from '@/pages/requests/utils/supplierCard'
import useNowTicker from '@/pages/requests/utils/useNowTicker'
import {
  getCanonicalFieldLabel,
  localizeRequestFieldLabel,
  localizeRequestStatus,
} from '@/pages/requests/utils/localizeRequestUi'
import {
  extractBlocks,
  isApResultAgentBlock,
} from '@/pages/requests/utils/workflow.utils'
import { getMockDB, startSupplierVerification } from '@/services/mockBackend'
import authUserStore from '@/stores/authUserStore'
import usePlaygroundStore from '@/stores/usePlaygroundStore'
import cn from '@/utils/cn'
import { parseUtcDate } from '@/utils/utcDate'

const formatPaymentSyncTime = (dateStr: any): string => {
  if (!dateStr) return ''
  const parsed = parseUtcDate(dateStr)
  if (!parsed) return String(dateStr)
  const ms = Math.abs(Date.now() - parsed.getTime())
  if (Number.isNaN(ms)) return String(dateStr)
  const secs = Math.floor(ms / 1000)
  if (secs < 60) return `${secs}s ago`
  const mins = Math.floor(secs / 60)
  if (mins < 60) return `${mins} min ago`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours} hr${hours > 1 ? 's' : ''} ago`
  const days = Math.floor(hours / 24)
  if (days < 7) return `${days} day${days > 1 ? 's' : ''} ago`
  return dayjs(parsed).format('DD-MMM-YYYY hh:mm A')
}

const formatErpSystem = (erp: string | null | undefined): string => {
  if (!erp) return 'SAP'
  const trimmed = String(erp).trim()
  if (trimmed === 'HANA Cloud' || trimmed === 'HANA') {
    return 'SAP HANA Cloud'
  }
  if (trimmed.includes('HANA') && !trimmed.includes('SAP')) {
    return `SAP ${trimmed}`
  }
  return trimmed
}
import {
  buildFieldMetaMap,
  findPreferredLineItemsTable,
  hasMeaningfulScalarValue,
  normalizeFieldKey,
  resolveFieldMeta,
} from '../../../Request'
import ApAgentRunRow from '../../agent-result/ApAgentRunRow'
import SplitResizeHandle, {
  RIGHT_PANE_MAX,
  useRightPaneWidth,
} from '../../generic-overview/SplitResizeHandle'
import Attachments from '../attachment/Attachments'
import Comments from '../comment/Comments'
import History from '../history/History'
import {
  getCompletionCard,
  getDuplicatePoMatch,
  getPoMatchingTone,
  isNonInvoiceDecision,
} from './completionCard'
import GlLineAccounts from './components/gl-coding/GlLineAccounts'
import { glLinesOf } from './components/gl-coding/glLines'
import { matterTone } from './components/matter-check/matterTone'
import useMatterLabel from './components/matter-check/useMatterLabel'
import {
  receiptMatchingOf,
  receiptTone,
} from './components/receipt-match/receiptMatching'
import ReceiptMatchReport from './components/receipt-match/ReceiptMatchReport'
import useReceiptLabels from './components/receipt-match/useReceiptLabels'
import LineItemTable from './LineItemTable'

// --- Helpers ---

const isUuid = (val: string | number | undefined | null): boolean => {
  if (typeof val !== 'string') return false
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    val,
  )
}

const getPctColorClass = (pct: number): string => {
  if (pct === 100) {
    return 'border-[var(--green-5)] bg-[var(--green-1)]/30 text-[var(--green-10)]'
  }
  if (pct > 0) {
    return 'border-[var(--orange-5)] bg-[var(--orange-1)]/30 text-[var(--orange-10)]'
  }
  return 'border-[var(--gray-4)] bg-[var(--gray-1)]/30 text-[var(--gray-11)]'
}

const fetchV6Binary = async (
  repoId: string,
  itemId: string,
  request?: RequestFileContext,
) => {
  const response = await fileApi.viewBinaryV6(
    repoId,
    itemId,
    'inline',
    undefined,
    request,
  )
  if (response?.data instanceof Blob) {
    const mimeType = response.data.type || 'application/pdf'
    const url = URL.createObjectURL(response.data)
    return { isBlob: true, mimeType, url }
  }
  return null
}

const fetchLegacyBinary = async (
  repoId: string,
  itemId: string,
  tenantId: any,
  userId: any,
  selectedFileId: any,
) => {
  const rId = Number(repoId)
  if (!Number.isNaN(rId) && rId > 0) {
    const tId = tenantId ? Number(tenantId) : 2
    const uId = userId ? String(userId) : '2'
    const response = await fileApi.viewBinary(
      tId,
      uId,
      rId,
      Number(itemId) || selectedFileId,
      2,
    )

    const base64 = response?.data?.file || response?.data
    if (typeof base64 === 'string') {
      const mimeType = getMimeTypeFromBase64(base64)
      const url = formatBase64Url(base64, mimeType)
      return { isBlob: false, mimeType, url }
    }
  }
  return null
}

const getStatusStyles = (statusType: string) => {
  switch (statusType) {
    case 'success':
      return 'bg-[var(--green-1)] text-[var(--green-9)]'
    case 'warning':
      return 'bg-[var(--orange-1)] text-[var(--orange-9)]'
    case 'danger':
      return 'bg-[var(--red-1)] text-[var(--red-9)]'
    case 'info':
      return 'bg-[var(--blue-1)] text-[var(--blue-9)]'
    default:
      return 'bg-[var(--gray-1)] text-[var(--gray-11)]'
  }
}

const getStatusBorderStyles = (statusType: string) => {
  switch (statusType) {
    case 'success':
      return 'border-[var(--green-3)] bg-[var(--green-1)] text-[var(--green-9)]'
    case 'warning':
      return 'border-[var(--orange-3)] bg-[var(--orange-1)] text-[var(--orange-9)]'
    case 'danger':
      return 'border-[var(--red-3)] bg-[var(--red-1)] text-[var(--red-9)]'
    case 'info':
      return 'border-[var(--blue-3)] bg-[var(--blue-1)] text-[var(--blue-9)]'
    default:
      return 'border-[var(--gray-3)] bg-[var(--gray-1)] text-[var(--gray-11)]'
  }
}

const updateValueInStructure = (obj: any, pathKey: string, val: any) => {
  if (
    obj[pathKey] &&
    typeof obj[pathKey] === 'object' &&
    'Invoice Value' in obj[pathKey]
  ) {
    obj[pathKey] = { ...obj[pathKey], 'Invoice Value': val }
  } else {
    obj[pathKey] = val
  }
}

const getRawVal = (obj: any, pathKey: string) => {
  if (
    obj[pathKey] &&
    typeof obj[pathKey] === 'object' &&
    'Invoice Value' in obj[pathKey]
  ) {
    return obj[pathKey]['Invoice Value']
  }
  return obj[pathKey]
}

const FIELD_KEYS_MAP: Record<string, string[]> = {
  amount: [
    'Amount',
    'Line Amount',
    'line amount',
    'LineAmount',
    'total',
    'amount',
    'line_amount',
    'lineAmount',
  ],
  description: ['Description', 'description', 'item_no', 'itemNo'],
  price: ['Price', 'rate', 'unit_price', 'price'],
  quantity: ['Quantity', 'quantity'],
}

const getFieldValueWithFallback = (item: any, keys: string[]) => {
  for (const k of keys) {
    const val = item[k]
    if (val && typeof val === 'object' && 'Invoice Value' in val) {
      const inner = val['Invoice Value']
      if (inner !== null && inner !== undefined && inner !== '') return inner
    } else if (val !== null && val !== undefined && val !== '') {
      return val
    }
  }
  return undefined
}

const updateFieldIfValid = (
  normalized: any,
  mainKey: string,
  fallbackKey: string,
  value: any,
) => {
  if (value !== undefined && value !== null && value !== '') {
    if (mainKey in normalized) {
      updateValueInStructure(normalized, mainKey, value)
    } else if (!normalized[fallbackKey]) {
      normalized[fallbackKey] = value
    }
  }
}

const normalizeExtractedLineItem = (item: any) => {
  const normalized = { ...item }

  const descVal = getFieldValueWithFallback(normalized, [
    'Description',
    'description',
    'Item Description',
    'item_description',
    'Material Description',
    'material_description',
    'materialdescription',
    'Product And Description',
    'product_and_description',
    'product_description',
    'item_no',
    'itemNo',
    'details',
    'desc',
    'item',
  ])
  updateFieldIfValid(normalized, 'Description', 'description', descVal)

  const qtyVal = getFieldValueWithFallback(normalized, [
    'Quantity',
    'quantity',
    'Qty',
    'qty',
    'Order Quantity',
    'order_quantity',
    'orderquantity',
    'Qty Ordered',
    'qty_ordered',
    'Qty Shipped',
    'qty_shipped',
    'qty_invoiced',
    'invoiced_qty',
    'quantity_invoiced',
    'poqty',
    'count',
    'units',
  ])
  updateFieldIfValid(normalized, 'Quantity', 'quantity', qtyVal)

  const priceVal = getFieldValueWithFallback(normalized, [
    'Price',
    'rate',
    'unit_price',
    'price',
    'Net Price',
    'net_price',
    'netprice',
    'Unit Price',
    'unit_rate',
    'Unit Cost',
    'unit_cost',
    'unitprice',
    'unitcost',
    'cost',
  ])
  updateFieldIfValid(normalized, 'Price', 'rate', priceVal)

  const amtVal = getFieldValueWithFallback(normalized, [
    'Amount',
    'Line Amount',
    'line amount',
    'LineAmount',
    'total',
    'amount',
    'Net Value',
    'net_value',
    'netvalue',
    'line_amount',
    'lineAmount',
    'Total Amount',
    'total_amount',
    'Net Price',
    'net_price',
    'extended',
    'extended_amount',
    'total_price',
  ])
  updateFieldIfValid(normalized, 'Amount', 'amount', amtVal)

  const lineNoVal = getFieldValueWithFallback(normalized, [
    'Line No',
    'Line #',
    'line_no',
    'Line',
    'line',
    'Item Number',
    'item_number',
    'itemnumber',
    'line_number',
    'lineNumber',
    'seq_no',
    'sr_no',
    'sl_no',
    'sno',
  ])
  if (lineNoVal !== undefined && lineNoVal !== null && lineNoVal !== '') {
    normalized['Line No'] = lineNoVal
    normalized['Line'] = lineNoVal
  }

  // Auto-calculate Amount if missing or zero but Qty & Price are present
  const currentAmt = getFieldValueWithFallback(normalized, [
    'Amount',
    'amount',
    'total',
    'Line Amount',
  ])
  if (!currentAmt || currentAmt === '0' || currentAmt === '0.00') {
    const q = Number.parseFloat(
      String(
        getRawVal(normalized, 'Quantity') ?? getRawVal(normalized, 'Qty') ?? '',
      ).replace(/[^0-9.-]+/g, ''),
    )
    const p = Number.parseFloat(
      String(
        getRawVal(normalized, 'Price') ?? getRawVal(normalized, 'rate') ?? '',
      ).replace(/[^0-9.-]+/g, ''),
    )
    if (!Number.isNaN(q) && !Number.isNaN(p) && q > 0 && p > 0) {
      const calc = (q * p).toFixed(2)
      updateFieldIfValid(normalized, 'Amount', 'amount', calc)
    }
  }

  return normalized
}

const getCanonicalColumnKey = (rawKey: string): string => {
  if (!rawKey || !rawKey.trim()) return ''
  const normalized = rawKey
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, '')

  if (
    normalized === 'description' ||
    normalized === 'descriptior' ||
    normalized === 'itemdescription' ||
    normalized === 'materialdescription' ||
    normalized === 'productdescription' ||
    normalized === 'productanddescription' ||
    normalized === 'details' ||
    normalized === 'desc' ||
    normalized === 'itemno' ||
    normalized === 'item_no' ||
    normalized === 'item'
  ) {
    return 'Description'
  }

  if (
    normalized === 'qty' ||
    normalized === 'quantity' ||
    normalized === 'qtyinvoiced' ||
    normalized === 'quantityinvoiced' ||
    normalized === 'invoicedqty' ||
    normalized === 'qtyordered' ||
    normalized === 'orderquantity' ||
    normalized === 'qtyshipped' ||
    normalized === 'orderqty' ||
    normalized === 'poqty' ||
    normalized === 'count' ||
    normalized === 'units'
  ) {
    return 'Qty'
  }

  if (
    normalized === 'price' ||
    normalized === 'rate' ||
    normalized === 'unitprice' ||
    normalized === 'unitrate' ||
    normalized === 'priceunit' ||
    normalized === 'unitcost' ||
    normalized === 'netprice' ||
    normalized === 'cost'
  ) {
    return 'Price'
  }

  if (
    normalized === 'lineno' ||
    normalized === 'linenumber' ||
    normalized === 'line' ||
    normalized === 'line#' ||
    normalized === 'itemnumber' ||
    normalized === 'itemno' ||
    normalized === 'seqno' ||
    normalized === 'srno' ||
    normalized === 'slno' ||
    normalized === 'sno'
  ) {
    return 'Line No'
  }

  if (
    normalized === 'amount' ||
    normalized === 'lineamount' ||
    normalized === 'totalamount' ||
    normalized === 'total' ||
    normalized === 'netamount' ||
    normalized === 'grossamount' ||
    normalized === 'netprice' ||
    normalized === 'netvalue' ||
    normalized === 'totalprice' ||
    normalized === 'extended' ||
    normalized === 'extendedamount'
  ) {
    return 'Amount'
  }

  if (
    normalized === 'uom' ||
    normalized === 'unit' ||
    normalized === 'unitofmeasure'
  ) {
    return 'UOM'
  }

  if (
    normalized === 'partnumber' ||
    normalized === 'materialid' ||
    normalized === 'partno' ||
    normalized === 'itemcode'
  ) {
    return 'Part Number'
  }

  return rawKey.trim()
}

const updateItemField = (item: any, fieldKey: string, value: any) => {
  const fields =
    FIELD_KEYS_MAP[fieldKey] || FIELD_KEYS_MAP[fieldKey.toLowerCase()]
  if (fields) {
    for (const key of fields) {
      if (key in item) {
        updateValueInStructure(item, key, value)
      }
    }
  }

  const canonical = getCanonicalColumnKey(fieldKey)
  if (canonical === 'Qty') {
    ;['Qty', 'Quantity', 'quantity', 'qty'].forEach((k) => {
      if (k in item) updateValueInStructure(item, k, value)
    })
  } else if (canonical === 'Price') {
    ;['Price', 'rate', 'unit_price', 'price'].forEach((k) => {
      if (k in item) updateValueInStructure(item, k, value)
    })
  } else if (canonical === 'Amount') {
    ;[
      'Amount',
      'Line Amount',
      'line amount',
      'LineAmount',
      'total',
      'amount',
      'line_amount',
      'lineAmount',
    ].forEach((k) => {
      if (k in item) updateValueInStructure(item, k, value)
    })
  } else if (canonical === 'Description') {
    ;['Description', 'description', 'item_no', 'itemNo', 'descriptior'].forEach(
      (k) => {
        if (k in item) updateValueInStructure(item, k, value)
      },
    )
  } else {
    updateValueInStructure(item, fieldKey, value)
  }
}

const recalculateItemAmount = (item: any) => {
  const qtyVal =
    item.Quantity?.['Invoice Value'] ??
    item.quantity ??
    item.Qty?.['Invoice Value'] ??
    item.Qty ??
    item.qty
  const priceVal =
    item.Price?.['Invoice Value'] ??
    item.rate ??
    item.unit_price ??
    item.price ??
    item.Price

  const qtyNum = Number.parseFloat(String(qtyVal).replace(/[^0-9.-]+/g, ''))
  const priceNum = Number.parseFloat(String(priceVal).replace(/[^0-9.-]+/g, ''))

  if (!Number.isNaN(qtyNum) && !Number.isNaN(priceNum)) {
    const calculatedAmount = qtyNum * priceNum
    const formattedAmount = calculatedAmount.toFixed(2)
    const amountKeys = [
      'Amount',
      'Line Amount',
      'line amount',
      'LineAmount',
      'total',
      'amount',
      'line_amount',
      'lineAmount',
    ]
    let updatedAny = false
    for (const k of amountKeys) {
      if (k in item) {
        updateValueInStructure(item, k, formattedAmount)
        updatedAny = true
      }
    }
    if (!updatedAny) {
      updateValueInStructure(item, 'Amount', formattedAmount)
    }
  }
}

const getMimeTypeFromBase64 = (base64: string): string => {
  if (base64.startsWith('/9j/')) return 'image/jpeg'
  if (base64.startsWith('iVBORw0KGgo')) return 'image/png'
  return 'application/pdf'
}

const formatBase64Url = (base64: string, mimeType: string): string => {
  return base64.startsWith('data:')
    ? base64
    : `data:${mimeType};base64,${base64}`
}

const formatAgentStatusLabel = (status?: string | null) => {
  if (!status) return '---'
  return status
    .replaceAll('_', ' ')
    .toLowerCase()
    .replace(/\b\w/g, (char) => char.toUpperCase())
}

const getAgentStatusType = (
  status?: string | null,
  positiveValues: string[] = [],
  warningValues: string[] = [],
): 'success' | 'warning' | 'default' => {
  const normalized = String(status || '').toUpperCase()
  if (!normalized) return 'default'
  if (
    positiveValues.some((value) => normalized.includes(value)) ||
    ['MATCHED', 'ACTIVE', 'VALID', 'VERIFIED', 'APPROVED', 'PRESENT'].some(
      (value) => normalized.includes(value),
    )
  ) {
    return 'success'
  }
  if (
    warningValues.some((value) => normalized.includes(value)) ||
    [
      'NOT_PRESENT',
      'REVIEW',
      'PARTIAL',
      'PENDING',
      'MANUAL',
      'DETECTED',
      'MISMATCH',
      'NOT_MATCHED',
      'INVALID',
      'FAILED',
    ].some((value) => normalized.includes(value))
  ) {
    return 'warning'
  }
  return 'default'
}

const getGlValidationDisplay = (agentData: any) => {
  const glValidation = agentData?.gl_validation
  const legacyGlMatching = agentData?.gl_matching
  const status =
    glValidation?.status || legacyGlMatching?.status || 'Not Available'
  const account =
    glValidation?.account ||
    glValidation?.gl_account ||
    glValidation?.matched_account ||
    legacyGlMatching?.account ||
    ''

  return {
    account,
    status: formatAgentStatusLabel(status),
    // "Not matched" and "Partially matched" hold the word "matched" too.
    statusType: /^(NOT|PARTIALLY)[_ ]MATCHED$/i.test(status)
      ? ('warning' as const)
      : getAgentStatusType(status, ['MATCHED', 'VERIFIED', 'VALID']),
  }
}

const getBackOrderDisplay = (agentData: any) => {
  const backOrder = agentData?.back_order || agentData?.backorder
  const detected = backOrder?.detected === true
  const missingCount = backOrder?.missing_qty_by_item?.length || 0
  const recommendation = backOrder?.recommendation

  if (detected) {
    let valueStr = 'Back order detected'
    if (missingCount > 0) {
      valueStr = `${missingCount} item${missingCount === 1 ? '' : 's'} affected`
    } else if (recommendation) {
      valueStr = formatAgentStatusLabel(recommendation)
    }

    return {
      status: 'Detected',
      statusType: 'warning' as const,
      value: valueStr,
    }
  }

  return {
    status: 'None',
    statusType: 'success' as const,
    value: recommendation
      ? formatAgentStatusLabel(recommendation)
      : 'No back order',
  }
}

const hasGlValidationData = (agentData: any) => {
  const glValidation = agentData?.gl_validation
  const legacyGlMatching = agentData?.gl_matching
  return (
    (!!glValidation && typeof glValidation === 'object') ||
    (!!legacyGlMatching && typeof legacyGlMatching === 'object')
  )
}

const hasBackOrderData = (agentData: any) => {
  const backOrder = agentData?.back_order || agentData?.backorder
  return !!backOrder && typeof backOrder === 'object'
}

const getParsedFormData = (row: any): any => {
  if (!row?.formData) return {}
  if (typeof row.formData === 'object') {
    return row.formData.fields || row.formData || {}
  }
  if (typeof row.formData === 'string') {
    try {
      const parsed = JSON.parse(row.formData)
      return parsed.fields || parsed || {}
    } catch {
      return {}
    }
  }
  return {}
}

const getFromObjectOrVal = (obj: any): string | null => {
  if (!obj) return null
  if (typeof obj !== 'object') return String(obj)
  const val = obj.payment_terms ?? obj.terms ?? obj.payment_term ?? obj.term
  return val ? String(val) : null
}

const getFromFields = (fields: any): string | null => {
  if (!fields) return null
  return (
    fields['Payment Terms'] ??
    fields['payment_terms'] ??
    fields['Terms'] ??
    fields['terms']
  )
}

const extractPaymentTerms = (
  row: any,
  agentData: any,
  formModel?: any,
): string => {
  if (formModel) {
    if (
      formModel['vxnKCXsXkz8_acPogKe'] &&
      formModel['vxnKCXsXkz8_acPogKe'] !== '-'
    ) {
      return String(formModel['vxnKCXsXkz8_acPogKe'])
    }
    if (
      formModel['vxnKCXs-Xkz8_acPog-Ke'] &&
      formModel['vxnKCXs-Xkz8_acPog-Ke'] !== '-'
    ) {
      return String(formModel['vxnKCXs-Xkz8_acPog-Ke'])
    }
    if (
      formModel['BsPnOsYv6F1fbzWsTpXCW'] &&
      formModel['BsPnOsYv6F1fbzWsTpXCW'] !== '-'
    ) {
      return String(formModel['BsPnOsYv6F1fbzWsTpXCW'])
    }
    const keys = ['Payment Terms', 'payment_terms', 'Terms', 'terms']
    for (const k of keys) {
      if (formModel[k] && formModel[k] !== '-') {
        return String(formModel[k])
      }
    }
  }

  if (!row) return '-'
  const parsedForm = getParsedFormData(row)

  if (
    parsedForm['vxnKCXsXkz8_acPogKe'] &&
    parsedForm['vxnKCXsXkz8_acPogKe'] !== '-'
  ) {
    return String(parsedForm['vxnKCXsXkz8_acPogKe'])
  }
  if (
    parsedForm['vxnKCXs-Xkz8_acPog-Ke'] &&
    parsedForm['vxnKCXs-Xkz8_acPog-Ke'] !== '-'
  ) {
    return String(parsedForm['vxnKCXs-Xkz8_acPog-Ke'])
  }
  if (
    parsedForm['BsPnOsYv6F1fbzWsTpXCW'] &&
    parsedForm['BsPnOsYv6F1fbzWsTpXCW'] !== '-'
  ) {
    return String(parsedForm['BsPnOsYv6F1fbzWsTpXCW'])
  }

  const fromRow = getFromObjectOrVal(row.payment_terms ?? row.paymentTerms)
  if (fromRow && fromRow !== '-') return fromRow

  const rowTerms = row.terms ?? row.payment_term ?? row.paymentTerms
  if (rowTerms && typeof rowTerms !== 'object' && rowTerms !== '-')
    return String(rowTerms)

  const fromForm =
    getFromFields(row.formData?.fields) ?? getFromFields(row.formData)
  if (fromForm && fromForm !== '-') return String(fromForm)

  const fromAgent = getFromObjectOrVal(agentData?.payment_terms)
  if (fromAgent && fromAgent !== '-') return fromAgent

  const header = agentData?.['Extracted Invoice JSON']?.invoice_header
  const fromHeader = getFromFields(header)
  if (fromHeader && fromHeader !== '-') return String(fromHeader)

  return '-'
}

const extractDueDate = (row: any, agentData: any, formModel?: any): string => {
  if (formModel) {
    const val =
      formModel['792IWMnNXLKyfXjCGcowU'] ||
      formModel['kjQFGFMRYBzLnAz9Yrx_c'] ||
      formModel['Due Date'] ||
      formModel['due_date'] ||
      formModel['Due_Date'] ||
      formModel['DueDate']
    if (val && val !== '-') return String(val)
  }

  if (!row) return '-'
  const parsedForm = getParsedFormData(row)

  let val =
    parsedForm['792IWMnNXLKyfXjCGcowU'] ||
    parsedForm['kjQFGFMRYBzLnAz9Yrx_c'] ||
    parsedForm['Due Date'] ||
    parsedForm['due_date'] ||
    parsedForm['Due_Date'] ||
    row.dueDate ||
    row.due_date ||
    row.payment_terms?.due_date ||
    row.paymentTerms?.due_date ||
    row.paymentTerms?.dueDate ||
    row.formData?.fields?.['792IWMnNXLKyfXjCGcowU'] ||
    row.formData?.fields?.['kjQFGFMRYBzLnAz9Yrx_c'] ||
    row.formData?.fields?.['Due Date'] ||
    row.formData?.fields?.['due_date'] ||
    row.formData?.fields?.['Due_Date'] ||
    row.formData?.['Due Date'] ||
    row.formData?.['due_date'] ||
    row.formData?.['Due_Date'] ||
    agentData?.payment_terms?.due_date ||
    agentData?.['Extracted Invoice JSON']?.invoice_header?.['Due Date'] ||
    agentData?.['Extracted Invoice JSON']?.invoice_header?.['due_date'] ||
    agentData?.po_matching?.due_date

  // Only if due date is missing, calculate from invoice date + terms
  if (
    (!val || val === '-') &&
    (parsedForm['9F6tPVHoRnmONGx3kYJu2'] ||
      formModel?.['9F6tPVHoRnmONGx3kYJu2'])
  ) {
    const invDateStr =
      formModel?.['9F6tPVHoRnmONGx3kYJu2'] ||
      parsedForm['9F6tPVHoRnmONGx3kYJu2']
    const termsStr =
      formModel?.['vxnKCXsXkz8_acPogKe'] ||
      formModel?.['vxnKCXs-Xkz8_acPog-Ke'] ||
      formModel?.['BsPnOsYv6F1fbzWsTpXCW'] ||
      parsedForm['vxnKCXsXkz8_acPogKe'] ||
      parsedForm['vxnKCXs-Xkz8_acPog-Ke'] ||
      parsedForm['BsPnOsYv6F1fbzWsTpXCW'] ||
      ''
    const numMatch = /\d+/.exec(String(termsStr))
    if (numMatch) {
      const days = parseInt(numMatch[0], 10)
      try {
        const d = new Date(invDateStr)
        if (!isNaN(d.getTime())) {
          d.setDate(d.getDate() + days)
          val = d.toISOString().split('T')[0]
        }
      } catch (e) {}
    }
  }

  if (!val || val === '-') return '-'
  return String(val)
}

const computeDueDateInfo = (
  row: any,
  terms: string,
  dueDate: string,
  _formModel?: any,
): {
  calculationText: string
  daysText: string
  statusType: 'success' | 'warning' | 'danger' | 'info' | 'default'
  termsDisplay: string
} => {
  // Same rule as the inbox list: the due date, else invoice date + terms
  // (the shared inbox helper derives that when no due date was extracted).
  const daysDiff = resolveDaysUntilDue(
    dueDate && dueDate !== '-' ? dueDate : extractInboxDueDate(row),
    terms,
  )

  let termsDisplay = terms === '-' ? 'Immediate' : terms
  if (termsDisplay.toLowerCase() === 'immediate') {
    termsDisplay = '0 Days'
  } else {
    const numMatch = /\d+/.exec(termsDisplay)
    if (numMatch) {
      termsDisplay = `${numMatch[0]} Days`
    }
  }

  let calculationText = 'immediate'
  let statusType: 'success' | 'warning' | 'danger' | 'info' | 'default' =
    'danger'
  let daysText = '0 days'

  if (daysDiff === null) {
    const numMatch = /\d+/.exec(terms)
    if (numMatch) {
      const days = Number.parseInt(numMatch[0], 10)
      daysText = `${days} days`
      // Terms only (no due or invoice date): not a countdown.
      calculationText = 'Terms'
      statusType = days <= 15 ? 'warning' : 'info'
    } else {
      daysText = '0 days'
      calculationText = 'Immediate'
      statusType = 'danger'
    }
  } else if (daysDiff > 0) {
    daysText = `${daysDiff} days`
    calculationText = 'In due'
    statusType = daysDiff <= 15 ? 'warning' : 'info'
  } else if (daysDiff < 0) {
    daysText = `${Math.abs(daysDiff)} days`
    calculationText = 'Overdue'
    statusType = 'danger'
  } else {
    daysText = '0 days'
    calculationText = 'Immediate'
    statusType = 'danger'
  }

  return { calculationText, daysText, statusType, termsDisplay }
}

const hasMatterValidationData = (agentData: any) => {
  const matterValidation = agentData?.matter_validation
  if (!matterValidation || typeof matterValidation !== 'object') return false

  const status = String(matterValidation.status || '')
    .trim()
    .toUpperCase()
  if (!status || status === 'NOT_PRESENT') return false

  return true
}

const getMatterValidationDisplay = (agentData: any) => {
  const matterValidation = agentData?.matter_validation
  if (!matterValidation || typeof matterValidation !== 'object') {
    return {
      status: '---',
      statusType: 'default' as const,
      value: '---',
    }
  }

  const status = matterValidation.status || 'Unknown'
  const matterId = matterValidation.matter_id
  const clientName = matterValidation.client_name
  const reason =
    matterValidation.validation_details?.reason ||
    (matterValidation.needs_manual_entry ? 'Manual entry required' : '')

  const value =
    matterId || clientName
      ? [matterId, clientName].filter(Boolean).join(' · ')
      : reason || '---'

  return {
    status: formatAgentStatusLabel(status),
    statusType: matterTone(status),
    value,
  }
}

const getSupplierValidationDisplay = (agentData: any, formModel: any) => {
  const supplierValidation = agentData?.supplier_validation
  const supplierId =
    formModel?.['Supplier ID'] ||
    formModel?.['SupplierCode'] ||
    formModel?.['Supplier Code'] ||
    formModel?.['supplier_id'] ||
    formModel?.['Vendor ID'] ||
    formModel?.['vendor_id'] ||
    ''

  if (supplierValidation?.status) {
    let valueStr = 'Supplier verified'
    if (supplierId) {
      valueStr = supplierId
    } else if (supplierValidation.mismatch?.length) {
      const mismatchLen = supplierValidation.mismatch.length
      valueStr = `${mismatchLen} mismatch${mismatchLen === 1 ? '' : 'es'}`
    }

    return {
      status: formatAgentStatusLabel(supplierValidation.status),
      statusType: getAgentStatusType(supplierValidation.status, [
        'ACTIVE',
        'VERIFIED',
      ]),
      value: valueStr,
    }
  }

  return {
    status: supplierId ? 'Verified' : 'Not Verified',
    statusType: supplierId ? ('success' as const) : ('warning' as const),
    value: supplierId || 'No supplier ID found',
  }
}

const FALLBACK_PO_COLS_MAP: Record<string, string> = {
  '2z2Rh5MpXEaiHSaWlMThr': 'Line',
  '8nVIWBIeCFM6wgC7JOlzL': 'Class',
  'eEpfRP5JIbS8aFle8J615': 'Part Number',
  'eewd3Jx-Kx1ub1ZcjBt7L': 'Qty',
  'gRh9236whOB_ri9TtFaKq': 'Amount',
  'hy5p0sTmR4l7MkX5sWIuE': 'UOM',
  'ja59TImIXkfIm_EIy2dxJ': 'Tax Rate',
  'JXmxAE-HiQMv119GGn5N6': 'Ref Code',
  'kXPikEE9xLRxtpE9lGwFo': 'Weight',
  'STqVWjmFqexaezHTRAkFG': 'Rate',
  'Ywg9Bc_J8IyRglLcnrAWl': 'Date',
  'ZpY63z5PRSjClud4PDpKV': 'Description',
}

const normalizeColumnLabel = (label: string): string => {
  if (!label) return ''
  const norm = label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
  if (
    norm === 'qty' ||
    norm === 'quantity' ||
    norm === 'quantities' ||
    norm === 'orderqty' ||
    norm === 'orderquantity' ||
    norm === 'poqty' ||
    norm === 'qtyordered' ||
    norm === 'qtyshipped' ||
    norm === 'qtyinvoiced' ||
    norm === 'invoicedqty' ||
    norm === 'count' ||
    norm === 'units'
  ) {
    return 'Qty'
  }
  if (
    norm === 'line' ||
    norm === 'lin' ||
    norm === 'lineitem' ||
    norm === 'lineno' ||
    norm === 'lineid' ||
    norm === 'line#' ||
    norm === 'itemno' ||
    norm === 'itemid' ||
    norm === 'itemnumber' ||
    norm === 'pos' ||
    norm === 'seqno' ||
    norm === 'srno' ||
    norm === 'slno' ||
    norm === 'sno'
  ) {
    return 'Line'
  }
  if (
    norm === 'amount' ||
    norm === 'amountusd' ||
    norm === 'lineamount' ||
    norm === 'totalamount' ||
    norm === 'extended' ||
    norm === 'extendedamount' ||
    norm === 'total' ||
    norm === 'netvalue' ||
    norm === 'netamount' ||
    norm === 'grossamount' ||
    norm === 'totalprice' ||
    norm.startsWith('amount')
  ) {
    return 'Amount'
  }
  if (
    norm === 'price' ||
    norm === 'rate' ||
    norm === 'unitprice' ||
    norm === 'unitcost' ||
    norm === 'netprice' ||
    norm === 'unitrate' ||
    norm === 'cost'
  ) {
    return 'Price'
  }
  if (
    norm === 'description' ||
    norm === 'itemdescription' ||
    norm === 'materialdescription' ||
    norm === 'productdescription' ||
    norm === 'productanddescription' ||
    norm === 'desc' ||
    norm === 'item' ||
    norm === 'details'
  ) {
    return 'Description'
  }
  if (norm === 'uom' || norm === 'unit' || norm === 'unitofmeasure') {
    return 'UOM'
  }
  if (
    norm === 'partnumber' ||
    norm === 'materialid' ||
    norm === 'partno' ||
    norm === 'itemcode'
  ) {
    return 'Part Number'
  }
  return label.trim()
}

const getPoTableColumnsMapping = (formJson: any) => {
  const colMap = new Map<string, string>()
  if (!formJson) return colMap

  let form = formJson
  if (typeof form === 'string') {
    try {
      form = JSON.parse(form)
      if (form && typeof form === 'object' && 'formJson' in form) {
        const inner = JSON.parse(form.formJson)
        if (inner && typeof inner === 'object') {
          form = inner
        }
      }
    } catch (e) {
      return colMap
    }
  }

  if (!form || typeof form !== 'object') return colMap

  const controls: any[] = []
  const append = (list: any) => {
    if (Array.isArray(list)) controls.push(...list)
  }

  append(form.controllist)
  append(form.controlList)

  const panels = [
    ...(Array.isArray(form.panels) ? form.panels : []),
    ...(Array.isArray(form.secondaryPanels) ? form.secondaryPanels : []),
  ]

  panels.forEach((panel) => {
    append(panel?.controlList)
    append(panel?.controllist)
    append(panel?.fields)
  })

  const poControl = controls.find((c: any) => {
    const id = c?.id || c?.jsonId || c?.name || ''
    return String(id).toLowerCase().startsWith('awai')
  })

  if (poControl) {
    const cols =
      poControl?.settings?.specific?.tableColumns ||
      poControl?.tableColumns ||
      []
    cols.forEach((col: any) => {
      if (col?.id && col?.label) {
        colMap.set(col.id, col.label)
      }
    })
  }

  return colMap
}

// --- Components ---

const AnalysisCard = ({
  icon: Icon,
  isLoading = false,
  isPulsing = false,
  isSelected = false,
  status,
  statusContent, // NEW: optional node that replaces the plain status badge
  statusType = 'success',
  subtitle,
  title,
  value,
  onClick,
}: any) => {
  return (
    <div
      className={cn(
        'relative flex min-w-0 flex-1 flex-col gap-1.5 rounded-xl border p-2.5 transition-all duration-300 ease-in-out hover:scale-[1.02] hover:shadow-md active:scale-95',
        isSelected
          ? 'border-[var(--primary-9)] bg-[var(--primary-2)]/30 shadow-sm ring-1 ring-[var(--primary-9)]/20'
          : 'border-[var(--gray-3)] bg-surface hover:bg-[var(--gray-1)]',
        onClick && 'cursor-pointer',
      )}
      onClick={onClick}
    >
      {isPulsing && (
        <div className='pointer-events-none absolute inset-0 animate-pulse rounded-xl ring-2 ring-[var(--orange-6)]/50' />
      )}
      <div className='flex flex-wrap items-center justify-between gap-1'>
        <div
          className={cn(
            'shrink-0 rounded p-1.5 transition-colors',
            getStatusStyles(statusType),
          )}
        >
          <Icon className='h-3.5 w-3.5' />
        </div>
        {isLoading ? (
          <div className='h-5 w-14 animate-pulse rounded bg-[var(--gray-3)]' />
        ) : statusContent ? (
          statusContent
        ) : status ? (
          <div
            className={cn(
              'shrink-0 rounded-md border px-2 py-0.5 text-[9px] font-semibold',
              getStatusBorderStyles(statusType),
            )}
          >
            {status}
          </div>
        ) : null}
      </div>
      <div className='mt-0.5 flex min-w-0 flex-col gap-0.5'>
        <span className='text-[11px] leading-none font-semibold tracking-tight text-[var(--gray-11)]'>
          {title}
        </span>
        {isLoading ? (
          <div className='mt-1 h-4 w-24 animate-pulse rounded bg-[var(--gray-3)]' />
        ) : (
          <div
            className='text-[13px] leading-tight font-semibold text-[var(--gray-13)]'
            title={typeof value === 'string' ? value : undefined}
          >
            {value || '---'}
          </div>
        )}
        {subtitle && (
          <div className='mt-0.5 text-[10px] leading-none font-normal text-[var(--gray-10)]'>
            {subtitle}
          </div>
        )}
      </div>
    </div>
  )
}
const DetailReportView = ({
  children,
  icon: IconComponent,
  status,
  statusType = 'success',
  title,
  onClose,
}: any) => {
  const { t } = useLingui()
  return (
    <div className='animate-in fade-in slide-in-from-bottom-2 flex min-h-0 flex-1 flex-col bg-surface duration-300'>
      {/* Header */}
      <div className='flex shrink-0 items-center justify-between border-b border-[var(--gray-2)] bg-[var(--gray-1)] px-4 py-2.5'>
        <div className='flex items-center gap-2.5'>
          <button
            className='group flex items-center gap-1 text-xs font-semibold text-[var(--gray-11)] transition-all hover:text-[var(--gray-13)] active:scale-95'
            onClick={onClose}
          >
            <Icon
              className='h-4 w-4 transition-transform group-hover:-translate-x-0.5'
              name='tabler:arrow-left'
            />
            <span>{t`Back`}</span>
          </button>
          <div className='mx-1 h-4 w-[1px] bg-[var(--gray-2)]' />
          <div className='flex items-center gap-2'>
            <div className={cn('rounded-md p-1', getStatusStyles(statusType))}>
              <IconComponent className='h-4 w-4' />
            </div>
            <h3 className='text-sm font-semibold text-[var(--gray-13)]'>
              {title}
            </h3>
          </div>
        </div>
        <span
          className={cn(
            'rounded-md border px-2 py-0.5 text-[10px] font-semibold',
            getStatusBorderStyles(statusType),
          )}
        >
          {status}
        </span>
      </div>

      {/* Content */}
      <div className='flex-1 space-y-4 overflow-y-auto p-4'>{children}</div>
    </div>
  )
}

const normalizeComparable = (val: unknown) => {
  const str = String(val ?? '')
    .toLowerCase()
    .trim()
  if (!str || str === '-') return ''

  // Strip common currency symbols, commas, and spaces for numeric comparison
  const numericCleaned = str.replace(/[$€£¥₹,\s]/g, '')
  if (/^-?\d+(\.\d+)?$/.test(numericCleaned)) {
    const num = Number.parseFloat(numericCleaned)
    if (!Number.isNaN(num)) {
      return String(Number(num.toFixed(4)))
    }
  }

  // Strip trailing punctuation (like '.' or ',') and condense whitespace
  return str
    .replace(/[.,;:]+$/g, '')
    .trim()
    .replace(/\s+/g, ' ')
}

const hasComparableValue = (val: unknown) => {
  if (val === null || val === undefined) return false
  const normalized = String(val).trim()
  return normalized !== '' && normalized !== '-'
}

const getPoRowObj = (agentData: any, selectedItem: any, matchingProc: any) => {
  // 1. Direct po_row objects from agent data, selectedItem or matchingProc
  const directPoRows = [
    agentData?.po_row,
    agentData?.agentResponse?.po_row,
    agentData?._agentResponse?.po_row,
    selectedItem?.po_row,
    selectedItem?.agentResponse?.po_row,
    selectedItem?._agentResponse?.po_row,
    matchingProc?.po_row,
    matchingProc?.agentResponse?.po_row,
    matchingProc?._agentResponse?.po_row,
  ]

  for (const cand of directPoRows) {
    if (!cand) continue
    if (typeof cand === 'object' && !Array.isArray(cand)) {
      if (cand.po_row && typeof cand.po_row === 'object') return cand.po_row
      return cand
    }
    if (typeof cand === 'string') {
      try {
        const parsed = JSON.parse(cand)
        if (parsed && typeof parsed === 'object') {
          if (parsed.po_row && typeof parsed.po_row === 'object')
            return parsed.po_row
          return parsed
        }
      } catch {}
    }
  }

  // 2. Check if agentData or agentResponse itself contains PO row data
  const agentCandidates = [
    agentData,
    agentData?.agentResponse,
    agentData?._agentResponse,
    selectedItem?.agentResponse,
    selectedItem?._agentResponse,
    matchingProc?.agentResponse,
    matchingProc?._agentResponse,
  ]

  for (const cand of agentCandidates) {
    if (!cand) continue
    const parseObj = (obj: any) => {
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null
      if (obj.po_row && typeof obj.po_row === 'object') return obj.po_row
      if (
        (obj['PO Number'] || obj['po_number']) &&
        (obj['Supplier'] ||
          obj['Vendor Name'] ||
          obj['supplier'] ||
          obj['source'])
      ) {
        return obj
      }
      return null
    }

    if (typeof cand === 'object') {
      const match = parseObj(cand)
      if (match) return match
    }
    if (typeof cand === 'string') {
      try {
        const parsed = JSON.parse(cand)
        const match = parseObj(parsed)
        if (match) return match
      } catch {}
    }
  }

  return null
}

const getValueFromPoRow = (poRow: any, key: string) => {
  if (!poRow || typeof poRow !== 'object') return undefined

  if (
    key in poRow &&
    poRow[key] !== undefined &&
    poRow[key] !== null &&
    poRow[key] !== ''
  ) {
    return poRow[key]
  }

  const normalizePoKey = (k: string) => {
    const norm = k.toLowerCase().replace(/[^a-z0-9]/g, '')
    if (
      norm === 'vendor' ||
      norm === 'vendorname' ||
      norm === 'supplier' ||
      norm === 'suppliername'
    ) {
      return 'supplier'
    }
    if (norm === 'poamount' || norm === 'totaldue') {
      return 'poamount'
    }
    if (norm === 'invoiceamount' || norm === 'totalamount') {
      return 'invoiceamount'
    }
    if (norm === 'ponumber' || norm === 'pono' || norm === 'purchaseorder') {
      return 'ponumber'
    }
    if (norm === 'podate') {
      return 'podate'
    }
    if (norm === 'invoicedate') {
      return 'invoicedate'
    }
    if (norm === 'invoicenumber' || norm === 'invoiceno') {
      return 'invoicenumber'
    }
    if (norm === 'currency') {
      return 'currency'
    }
    return norm
  }

  const targetNormKey = normalizePoKey(key)

  if (
    targetNormKey === 'invoicedate' ||
    targetNormKey === 'invoicenumber' ||
    targetNormKey === 'invoiceamount'
  ) {
    for (const [pKey, pVal] of Object.entries(poRow)) {
      if (pVal === undefined || pVal === null || pVal === '') continue
      if (
        pKey === 'source' ||
        pKey === 'PO Line Item Mapped' ||
        pKey === 'source_type'
      )
        continue
      const pNormKey = normalizePoKey(pKey)
      if (pNormKey === targetNormKey) {
        return pVal
      }
    }
    return undefined
  }

  for (const [pKey, pVal] of Object.entries(poRow)) {
    if (pVal === undefined || pVal === null || pVal === '') continue
    if (
      pKey === 'source' ||
      pKey === 'PO Line Item Mapped' ||
      pKey === 'source_type'
    )
      continue

    const pNormKey = normalizePoKey(pKey)
    if (
      pNormKey === targetNormKey ||
      pKey.toLowerCase().trim() === key.toLowerCase().trim()
    ) {
      return pVal
    }
  }

  return undefined
}

const FormCard = ({
  fieldKey,
  hasAppliedSuggestion = false,
  highlight = false,
  icon: FieldIcon,
  invoiceValue,
  isAutoOpened = false,
  isLoading = false,
  label,
  missing = false,
  options = [],
  poSourceLabel = 'PO Master',
  poValue,
  score,
  source,
  type = 'text',
  value,
  onApplySuggestion,
  onChange,
  onDismissSuggestion,
  onFocus,
}: any) => {
  const { t } = useLingui()
  const [isEditing, setIsEditing] = useState(false)
  const [localValue, setLocalValue] = useState(value)
  const [userEdited, setUserEdited] = useState(false)
  const [appliedSource, setAppliedSource] = useState<string | null>(null)
  const [isAppliedLocally, setIsAppliedLocally] = useState(false)
  const [isDismissed, setIsDismissed] = useState(false)
  const appliedValueRef = useRef<unknown>(undefined)

  useEffect(() => {
    setLocalValue(value)
    setUserEdited(false)
    if (appliedValueRef.current !== value) {
      setAppliedSource(null)
    }
  }, [value])

  const isUsingPo =
    hasComparableValue(poValue) &&
    (normalizeComparable(value) === normalizeComparable(poValue) ||
      normalizeComparable(localValue) === normalizeComparable(poValue) ||
      appliedSource === 'po_master' ||
      appliedSource === 'sap' ||
      !hasComparableValue(value))

  const effectiveInvoiceVal = hasComparableValue(invoiceValue)
    ? invoiceValue
    : hasComparableValue(value)
      ? value
      : localValue

  const hasPoDifference =
    hasComparableValue(poValue) &&
    hasComparableValue(effectiveInvoiceVal) &&
    normalizeComparable(poValue) !== normalizeComparable(effectiveInvoiceVal) &&
    normalizeComparable(value) !== normalizeComparable(poValue) &&
    normalizeComparable(localValue) !== normalizeComparable(poValue)

  const isSuggestionAlreadyApplied =
    hasAppliedSuggestion ||
    isAppliedLocally ||
    isDismissed ||
    normalizeComparable(localValue) === normalizeComparable(poValue) ||
    normalizeComparable(value) === normalizeComparable(poValue)

  const trialViewOnly = useIsViewOnly()
  const canShowSuggestion = hasPoDifference && !isSuggestionAlreadyApplied

  const targetSuggestionValue = poValue
  const targetSuggestionSource = poSourceLabel

  const isPerfectMatch = isUsingPo
  const effectiveScore =
    score !== undefined &&
    score !== null &&
    Number(score) < 100 &&
    isPerfectMatch
      ? 100
      : score

  const activeSource = useMemo(() => {
    if (
      userEdited ||
      (localValue !== value &&
        localValue !== '-' &&
        localValue !== '' &&
        localValue !== null &&
        localValue !== undefined)
    ) {
      return 'manual'
    }
    if (appliedSource) {
      return appliedSource
    }
    if (isUsingPo) {
      return poSourceLabel.toLowerCase() === 'sap' ? 'sap' : 'po_master'
    }
    if (source) {
      return source
    }
    const normKey = String(label || '').toLowerCase()
    if (
      normKey.includes('terms') ||
      normKey.includes('due date') ||
      normKey.includes('status') ||
      normKey.includes('match')
    ) {
      return 'ai'
    }
    return 'ocr'
  }, [
    userEdited,
    localValue,
    value,
    appliedSource,
    isUsingPo,
    poSourceLabel,
    source,
    label,
  ])

  const renderSourceBadge = (src: string) => {
    const norm = String(src || '').toLowerCase()
    if (norm === 'manual') {
      return (
        <span
          className='inline-flex shrink-0 items-center gap-1 rounded border border-[var(--orange-3)] bg-[var(--orange-1)] px-1.5 py-0.5 text-[10px] font-normal text-[var(--orange-10)]'
          title={t`Source: Manual Entry`}
        >
          <Icon
            className='h-2.5 w-2.5 text-[var(--orange-9)]'
            name='lucide:pencil'
          />
          <span>{t`Manual`}</span>
        </span>
      )
    }
    if (
      norm === 'po_master' ||
      norm === 'po' ||
      norm === 'sap' ||
      norm === 'hana cloud'
    ) {
      const isSap =
        poSourceLabel.toLowerCase() === 'sap' ||
        norm === 'sap' ||
        norm === 'hana cloud'
      return (
        <span
          className='inline-flex shrink-0 items-center gap-1 rounded border border-[var(--blue-3)] bg-[var(--blue-1)] px-1.5 py-0.5 text-[10px] font-normal text-[var(--blue-10)]'
          title={
            isSap
              ? t`Source: SAP (HANA Cloud)`
              : t`Source: PO Master (ERP/Excel Data)`
          }
        >
          <Icon
            className='h-2.5 w-2.5 text-[var(--blue-9)]'
            name='lucide:database'
          />
          <span>{isSap ? t`SAP` : t`PO Master`}</span>
        </span>
      )
    }
    if (norm === 'ai' || norm === 'ai_agent') {
      return (
        <span
          className='inline-flex shrink-0 items-center gap-1 rounded border border-[var(--primary-3)] bg-[var(--primary-1)] px-1.5 py-0.5 text-[10px] font-normal text-[var(--primary-10)]'
          title='Source: AI Inferred'
        >
          <AiBrandIcon className='size-[10px] shrink-0' />
          <span>AI</span>
        </span>
      )
    }
    return (
      <span
        className='inline-flex shrink-0 items-center gap-1 rounded border border-[var(--teal-3)] bg-[var(--teal-1)] px-1.5 py-0.5 text-[10px] font-normal text-[var(--teal-10)]'
        title='Source: OCR Document'
      >
        <Icon
          className='h-2.5 w-2.5 text-[var(--teal-9)]'
          name='lucide:scan-text'
        />
        <span>OCR</span>
      </span>
    )
  }

  const applySourceValue = (nextValue: unknown) => {
    setIsAppliedLocally(true)
    appliedValueRef.current = nextValue
    setLocalValue(nextValue)
    const nextSource =
      poSourceLabel.toLowerCase() === 'sap' ? 'sap' : 'po_master'
    setAppliedSource(nextSource)
    setUserEdited(false)
    onChange?.(nextValue)
    onApplySuggestion?.(nextSource, nextValue)
  }

  const handleBlur = () => {
    setIsEditing(false)
    if (localValue !== value) {
      setUserEdited(true)
      onChange?.(localValue)
    }
  }

  const handleKeyDown = (e: any) => {
    if (e.key === 'Enter') handleBlur()
    if (e.key === 'Escape') {
      setLocalValue(value)
      setUserEdited(false)
      setIsEditing(false)
    }
  }

  let inputElement = null
  if (type === 'date') {
    inputElement = (
      <InputDate
        className='w-full font-semibold'
        value={localValue}
        onChange={(val: any) => {
          setLocalValue(val)
          setUserEdited(true)
          onFocus?.(val)
        }}
      />
    )
  } else if (type === 'dropdown') {
    const selectedOption =
      typeof localValue === 'string' && localValue !== '-'
        ? options.find(
            (opt: any) =>
              String(opt.id).toLowerCase() === localValue.toLowerCase(),
          ) || (localValue ? { id: localValue, name: localValue } : null)
        : null

    inputElement = (
      <InputSelect
        className='w-full font-semibold'
        options={options}
        searchPlaceholder='Search or add custom value...'
        value={selectedOption}
        creatable
        searchable
        onChange={(val: any) => {
          const stringVal =
            val?.name && typeof val.id === 'number' && val.id < 0
              ? String(val.name)
              : String(val?.id || val?.name || '')
          setLocalValue(stringVal)
          setUserEdited(true)
          onFocus?.(stringVal)
          onChange?.(stringVal)
          setTimeout(() => setIsEditing(false), 0)
        }}
      />
    )
  } else {
    inputElement = (
      <input
        className='w-full border-none bg-transparent p-0 text-[13px] font-semibold text-[var(--gray-13)] placeholder:font-normal focus:ring-0 focus:outline-none'
        placeholder={`Enter ${label}...`}
        type='text'
        value={localValue === '-' ? '' : localValue}
        autoFocus
        onBlur={handleBlur}
        onChange={(e) => {
          setLocalValue(e.target.value)
          setUserEdited(true)
          onFocus?.(e.target.value)
        }}
        onFocus={() => onFocus?.(localValue)}
        onKeyDown={handleKeyDown}
      />
    )
  }

  if (isEditing) {
    return (
      <div
        data-field-id={fieldKey || label}
        className={cn(
          'group flex items-start gap-3 rounded-lg border border-[var(--primary-3)] bg-surface p-3 shadow-sm ring-1 ring-[var(--primary-3)]/20',
          missing && 'border-red-8 bg-red-1 ring-red-4',
        )}
      >
        <div
          className={cn(
            'mt-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--gray-2)] text-[var(--gray-11)] transition-colors group-hover:bg-[var(--primary-3)] group-hover:text-[var(--primary-9)]',
            highlight && 'bg-[var(--green-9)]/10 text-[var(--green-9)]',
          )}
        >
          <FieldIcon className='h-3.5 w-3.5' />
        </div>
        <div className='min-w-0 flex-1'>
          <div className='mb-0.5 flex min-w-0 flex-wrap items-center justify-between gap-1'>
            <p className='min-w-0 shrink-0 text-[10px] font-semibold text-[var(--gray-11)]'>
              {label}
            </p>
            <div className='flex shrink-0 items-center gap-1.5'>
              {isLoading ? (
                <div className='h-3.5 w-12 animate-pulse rounded bg-[var(--gray-3)]' />
              ) : (
                <>
                  {effectiveScore !== undefined && effectiveScore !== null && (
                    <span
                      title={`Confidence Score: ${Math.round(Number(effectiveScore))}%`}
                      className={cn(
                        'inline-flex shrink-0 items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-normal transition-colors',
                        Number(effectiveScore) >= 90
                          ? 'border-[var(--green-3)] bg-[var(--green-1)] text-[var(--green-10)]'
                          : Number(effectiveScore) >= 70
                            ? 'border-[var(--orange-3)] bg-[var(--orange-1)] text-[var(--orange-10)]'
                            : 'border-[var(--red-3)] bg-[var(--red-1)] text-[var(--red-10)]',
                      )}
                    >
                      <Icon
                        className='h-2.5 w-2.5 shrink-0'
                        name={
                          Number(effectiveScore) >= 90
                            ? 'lucide:circle-check'
                            : Number(effectiveScore) >= 70
                              ? 'lucide:alert-circle'
                              : 'lucide:alert-triangle'
                        }
                      />
                      <span>{Math.round(Number(effectiveScore))}%</span>
                    </span>
                  )}
                  {renderSourceBadge(activeSource)}
                </>
              )}
            </div>
          </div>
          <div className='animate-in fade-in zoom-in-95 duration-200'>
            {inputElement}
          </div>
          {missing ? (
            <p className='mt-1 text-12 font-medium text-red-9'>
              {t`This field is required.`}
            </p>
          ) : null}
        </div>
      </div>
    )
  }

  return (
    <button
      data-field-id={fieldKey || label}
      type='button'
      className={cn(
        'group flex w-full cursor-pointer items-start gap-3 rounded-lg border border-none border-transparent bg-transparent p-3 text-left transition-all hover:border-[var(--gray-3)] hover:bg-surface hover:shadow-sm focus:ring-1 focus:ring-[var(--primary-3)]/50 focus:outline-none',
        missing && 'border border-solid border-red-8 bg-red-1',
      )}
      onClick={() => {
        setIsEditing(true)
        onFocus?.(localValue)
      }}
    >
      <div
        className={cn(
          'mt-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--gray-2)] text-[var(--gray-11)] transition-colors group-hover:bg-[var(--primary-3)] group-hover:text-[var(--primary-9)]',
          highlight && 'bg-[var(--green-9)]/10 text-[var(--green-9)]',
        )}
      >
        <FieldIcon className='h-3.5 w-3.5' />
      </div>
      <div className='min-w-0 flex-1'>
        <div className='mb-0.5 flex min-w-0 flex-wrap items-center justify-between gap-1'>
          <p className='min-w-0 shrink-0 text-[10px] font-semibold text-[var(--gray-11)]'>
            {label}
          </p>
          <div className='flex shrink-0 items-center gap-1.5'>
            {isLoading ? (
              <div className='h-3.5 w-12 animate-pulse rounded bg-[var(--gray-3)]' />
            ) : (
              <>
                {effectiveScore !== undefined && effectiveScore !== null && (
                  <span
                    title={`Confidence Score: ${Math.round(Number(effectiveScore))}%`}
                    className={cn(
                      'inline-flex shrink-0 items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-normal transition-colors',
                      Number(effectiveScore) >= 90
                        ? 'border-[var(--green-3)] bg-[var(--green-1)] text-[var(--green-10)]'
                        : Number(effectiveScore) >= 70
                          ? 'border-[var(--orange-3)] bg-[var(--orange-1)] text-[var(--orange-10)]'
                          : 'border-[var(--red-3)] bg-[var(--red-1)] text-[var(--red-10)]',
                    )}
                  >
                    <Icon
                      className='h-2.5 w-2.5 shrink-0'
                      name={
                        Number(effectiveScore) >= 90
                          ? 'lucide:circle-check'
                          : Number(effectiveScore) >= 70
                            ? 'lucide:alert-circle'
                            : 'lucide:alert-triangle'
                      }
                    />
                    <span>{Math.round(Number(effectiveScore))}%</span>
                  </span>
                )}
                {renderSourceBadge(activeSource)}
              </>
            )}
          </div>
        </div>
        {isLoading ? (
          <div className='mt-1 h-4 w-28 animate-pulse rounded bg-[var(--gray-3)]' />
        ) : (
          <div className='flex flex-col items-start gap-1.5'>
            <p
              className={cn(
                'text-[13px] leading-tight font-semibold text-[var(--gray-13)] transition-colors group-hover:text-[var(--primary-9)]',
                highlight && 'text-[var(--green-9)]',
                (value === '-' ||
                  value === null ||
                  value === undefined ||
                  value === '') &&
                  'font-medium text-[var(--gray-9)]',
              )}
            >
              {value === null || value === undefined || value === ''
                ? '-'
                : value}
            </p>
            {missing ? (
              <p className='text-12 font-medium text-red-9'>
                {t`This field is required.`}
              </p>
            ) : null}
            {canShowSuggestion && (
              // Trial ended (view only): the suggestion shows, but cannot be applied.
              <div
                aria-disabled={trialViewOnly || undefined}
                data-view-only={trialViewOnly || undefined}
                role='button'
                tabIndex={trialViewOnly ? -1 : 0}
                className={cn(
                  'group/suggest animate-in fade-in zoom-in-95 mt-0.5 flex w-full cursor-pointer items-start justify-between gap-2 rounded-md border-l-4 border-l-[var(--primary-9)] bg-[var(--primary-2)] px-2.5 py-1 text-xs transition-all duration-200 hover:bg-[var(--primary-2)] active:scale-98',
                  trialViewOnly &&
                    'cursor-not-allowed opacity-60 active:scale-100',
                )}
                onClick={(e) => {
                  e.stopPropagation()
                  if (trialViewOnly) return
                  applySourceValue(targetSuggestionValue)
                }}
                onKeyDown={(e) => {
                  if (trialViewOnly) return
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    e.stopPropagation()
                    applySourceValue(targetSuggestionValue)
                  }
                }}
              >
                <div className='min-w-0 flex-1 text-xs leading-normal'>
                  <span className='inline-flex items-center gap-1 align-middle'>
                    <AiBrandIcon
                      className='size-[13px] shrink-0'
                      variant='outline-purple'
                    />
                    <span className='font-semibold text-[var(--primary-9)]'>
                      {targetSuggestionSource}
                    </span>
                    <span className='text-[var(--primary-9)]/60'>·</span>
                  </span>{' '}
                  <span className='inline-block max-w-[calc(100%-80px)] truncate align-middle font-bold text-[var(--gray-13)] group-hover/suggest:inline group-hover/suggest:max-w-none group-hover/suggest:break-words group-hover/suggest:whitespace-normal'>
                    {String(targetSuggestionValue ?? '')}
                  </span>
                </div>
                <div className='flex shrink-0 items-center gap-1.5'>
                  <span className='font-bold text-[var(--primary-9)] transition-colors group-hover/suggest:underline'>
                    {t`Apply`}
                  </span>
                  <button
                    className='rounded p-0.5 text-[var(--primary-9)]/60 hover:bg-[var(--primary-3)] hover:text-[var(--primary-9)]'
                    title={t`Dismiss suggestion`}
                    type='button'
                    onClick={(e) => {
                      e.stopPropagation()
                      setIsDismissed(true)
                      onDismissSuggestion?.()
                    }}
                  >
                    <Icon className='h-3 w-3' name='lucide:x' />
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </button>
  )
}

const SummarySkeleton = () => (
  <div className='flex-1 animate-pulse space-y-6 overflow-y-auto px-4 pb-8'>
    <div className='space-y-5 rounded-xl border border-[var(--gray-3)]/10 bg-surface p-6 shadow-sm'>
      <div className='flex items-start justify-between'>
        <div className='flex items-center gap-4'>
          <div className='h-12 w-12 rounded-xl bg-[var(--gray-2)]' />
          <div className='space-y-2'>
            <div className='h-3 w-24 rounded bg-[var(--gray-2)]' />
            <div className='h-5 w-40 rounded bg-[var(--gray-2)]' />
          </div>
        </div>
        <div className='h-7 w-20 rounded-full bg-[var(--gray-2)]' />
      </div>
      <div className='h-20 w-full rounded-xl bg-[var(--gray-1)]' />
    </div>
    <div className='grid grid-cols-2 gap-4'>
      {[1, 2, 3, 4].map((i) => (
        <div
          className='space-y-3 rounded-xl border border-[var(--gray-3)]/10 bg-surface p-4'
          key={i}
        >
          <div className='h-3 w-16 rounded bg-[var(--gray-2)]' />
          <div className='h-5 w-28 rounded bg-[var(--gray-2)]' />
        </div>
      ))}
    </div>
  </div>
)

// --- Main App ---

const skeletonRows = ['skeleton-row-0', 'skeleton-row-1', 'skeleton-row-2']
// const LINE_ITEM_LEFT_WIDTHS = [60, 100, 100]
const LINE_ITEM_SCORE_WIDTH = 55
const LINE_ITEM_ACTION_WIDTH = 38
// const LINE_ITEM_DEFAULT_WIDTH = 50

const isLineItemAmountColumn = (key: string) => {
  const normalizedKey = key.toLowerCase().replace(/[\s_-]+/g, '')
  return (
    normalizedKey === 'lineamount' ||
    normalizedKey === 'amount' ||
    normalizedKey === 'totalamount' ||
    normalizedKey === 'total' ||
    normalizedKey === 'netamount' ||
    normalizedKey === 'grossamount' ||
    normalizedKey === 'netprice' ||
    normalizedKey === 'totalprice' ||
    normalizedKey === 'extended' ||
    normalizedKey === 'extendedamount' ||
    normalizedKey.includes('amount') ||
    normalizedKey.includes('total')
  )
}

const formatValueToTwoDecimals = (val: any) => {
  if (val === undefined || val === null || val === '') return ''
  const num = Number.parseFloat(String(val).replace(/[^0-9.-]+/g, ''))
  return Number.isNaN(num) ? val : num.toFixed(2)
}

const formatLineItemFields = (item: any, counter: number) => {
  const normalizedItem = normalizeExtractedLineItem(item)
  if (!normalizedItem._id) {
    normalizedItem._id = item._id || item.id || `li-${counter}`
  }

  if (!normalizedItem['Line No'] && !normalizedItem['Line']) {
    normalizedItem['Line No'] = counter + 1
    normalizedItem['Line'] = counter + 1
  }

  // Format Price/Rate
  if ('Price' in normalizedItem)
    updateValueInStructure(
      normalizedItem,
      'Price',
      formatValueToTwoDecimals(getRawVal(normalizedItem, 'Price')),
    )
  if ('rate' in normalizedItem)
    updateValueInStructure(
      normalizedItem,
      'rate',
      formatValueToTwoDecimals(getRawVal(normalizedItem, 'rate')),
    )
  if ('unit_price' in normalizedItem)
    updateValueInStructure(
      normalizedItem,
      'unit_price',
      formatValueToTwoDecimals(getRawVal(normalizedItem, 'unit_price')),
    )
  if ('price' in normalizedItem && !normalizedItem.rate)
    normalizedItem.rate = formatValueToTwoDecimals(
      getRawVal(normalizedItem, 'price'),
    )

  // Format Amount
  if ('Amount' in normalizedItem)
    updateValueInStructure(
      normalizedItem,
      'Amount',
      formatValueToTwoDecimals(getRawVal(normalizedItem, 'Amount')),
    )
  if ('total' in normalizedItem)
    updateValueInStructure(
      normalizedItem,
      'total',
      formatValueToTwoDecimals(getRawVal(normalizedItem, 'total')),
    )
  if ('amount' in normalizedItem)
    updateValueInStructure(
      normalizedItem,
      'amount',
      formatValueToTwoDecimals(getRawVal(normalizedItem, 'amount')),
    )
  if ('line_amount' in normalizedItem && !normalizedItem.amount)
    normalizedItem.amount = formatValueToTwoDecimals(
      getRawVal(normalizedItem, 'line_amount'),
    )

  // Ensure Amount is calculated if missing/zero
  const finalAmt =
    getRawVal(normalizedItem, 'Amount') ??
    getRawVal(normalizedItem, 'amount') ??
    getRawVal(normalizedItem, 'total')
  if (!finalAmt || finalAmt === '0' || finalAmt === '0.00') {
    const q = Number.parseFloat(
      String(
        getRawVal(normalizedItem, 'Quantity') ??
          getRawVal(normalizedItem, 'Qty') ??
          getRawVal(normalizedItem, 'quantity') ??
          '',
      ).replace(/[^0-9.-]+/g, ''),
    )
    const p = Number.parseFloat(
      String(
        getRawVal(normalizedItem, 'Price') ??
          getRawVal(normalizedItem, 'rate') ??
          getRawVal(normalizedItem, 'unit_price') ??
          '',
      ).replace(/[^0-9.-]+/g, ''),
    )
    if (!Number.isNaN(q) && !Number.isNaN(p) && q > 0 && p > 0) {
      const calc = (q * p).toFixed(2)
      updateFieldIfValid(normalizedItem, 'Amount', 'amount', calc)
    }
  }

  return normalizedItem
}

// --- Mock Data & Helpers for Backorder History Flow ---
const MOCK_PREVIOUS_BACKORDERS: Record<string, any> = {
  'MSP-REQ-55': {
    detected: true,
    full_filled: false,
    missing_qty_by_item: [
      {
        amount: 1050.0,
        description: 'Office Chair - Ergonomic',
        invoice_qty: 3,
        po_line_id: '1',
        po_qty: 10,
        price: 150.0,
        reason: 'SHORT_SHIP',
        remaining: 7,
      },
      {
        amount: 45.0,
        description: 'Delivery Charges',
        invoice_qty: 0,
        po_line_id: '2',
        po_qty: 1,
        price: 45.0,
        reason: 'SHORT_SHIP',
        remaining: 1,
      },
    ],
    reason:
      'PO #00026648: Initial shipment of Office Chairs had 3 units invoiced, leaving 7 remaining. Ticket MSP-REQ-55 created to track balance.',
    recommendation: 'WAIT_FOR_BALANCE',
  },
}

const getRecommendationMeta = (rec?: string) => {
  const r = String(rec || '').toUpperCase()
  if (r === 'REJECT_TRANSACTION' || r === 'REJECT') {
    return {
      bg: 'bg-[var(--red-1)]/50',
      chip: 'border border-[var(--red-3)] bg-[var(--red-1)] text-[var(--red-9)]',
      icon: 'tabler:x',
      label: staticT`Reject Transaction`,
    }
  }
  if (r.includes('WAIT')) {
    return {
      bg: 'bg-[var(--blue-1)]/50',
      chip: 'border border-[var(--blue-3)] bg-[var(--blue-1)] text-[var(--blue-9)]',
      icon: 'tabler:hourglass-high',
      label: staticT`Wait for Balance`,
    }
  }
  if (r.includes('CONTACT')) {
    return {
      bg: 'bg-[var(--purple-1)]/50',
      chip: 'border border-[var(--purple-3)] bg-[var(--purple-1)] text-[var(--purple-9)]',
      icon: 'tabler:message-circle',
      label: staticT`Contact Vendor`,
    }
  }
  if (r.includes('CANCEL')) {
    return {
      bg: 'bg-[var(--red-1)]/50',
      chip: 'border border-[var(--red-3)] bg-[var(--red-1)] text-[var(--red-9)]',
      icon: 'tabler:ban',
      label: staticT`Cancel Remaining`,
    }
  }
  return {
    bg: 'bg-[var(--gray-1)]/50',
    chip: 'border border-[var(--gray-3)] bg-[var(--gray-1)] text-[var(--gray-11)]',
    icon: 'tabler:dots',
    label: rec || 'No Action',
  }
}

const unwrapPlaygroundValue = (value: any) => {
  if (value && typeof value === 'object') {
    if ('Invoice Value' in value) return value['Invoice Value']
    if ('value' in value) return value.value
  }
  return value
}

const firstPlaygroundValue = (...values: any[]) => {
  for (const value of values) {
    const unwrapped = unwrapPlaygroundValue(value)
    if (
      unwrapped !== undefined &&
      unwrapped !== null &&
      unwrapped !== '' &&
      unwrapped !== '-'
    ) {
      return unwrapped
    }
  }
  return undefined
}

const toPlaygroundString = (value: any, fallback = '') => {
  const resolved = firstPlaygroundValue(value)
  return resolved === undefined ? fallback : String(resolved)
}

const toPlaygroundAmount = (value: any) => {
  const resolved = firstPlaygroundValue(value)
  if (resolved === undefined) return 0

  const numeric = Number.parseFloat(String(resolved).replace(/[^0-9.-]+/g, ''))
  return Number.isNaN(numeric) ? String(resolved) : numeric
}

const Overview = (props: any) => {
  const { i18n, t } = useLingui()
  const {
    agentData,
    allowedLabels,
    formDefinition,
    formModel,
    isFourthItem,
    isProcessing,
    isThirdItem: _isThirdItem,
    processId,
    repositoryId,
    selectedItem,
    selectedWorkflow,
    transactionId,
    viewOnly,
    workflowId,
    setFormModel,
  } = props

  const rawWorkflowData = requestStore((state) => state.rawWorkflowData)
  const fieldMetaMap = useMemo(
    () =>
      buildFieldMetaMap(selectedWorkflow || rawWorkflowData, formDefinition),
    [selectedWorkflow, rawWorkflowData, formDefinition],
  )

  // Invoice Process only: Extracted Data follows the form's field order (the same order as Accounts Payable's
  // form), with fields that are not on the form after them. Other workflows keep the order of the saved data.
  const formFieldRank = useMemo(() => {
    const workflow = (selectedWorkflow || rawWorkflowData) as
      | null
      | undefined
      | { name?: unknown; settings?: { general?: { name?: unknown } } }
    const name = workflow?.name ?? workflow?.settings?.general?.name
    if (
      typeof name !== 'string' ||
      name.trim().toLowerCase() !== 'invoice process'
    )
      return null
    const rankOfEntry = new Map<object, number>()
    fieldMetaMap.forEach((entry) => {
      if (!rankOfEntry.has(entry)) rankOfEntry.set(entry, rankOfEntry.size)
    })
    return (key: string): number => {
      const entry =
        fieldMetaMap.get(String(key).toLowerCase()) ??
        fieldMetaMap.get(normalizeFieldKey(key))
      return entry
        ? (rankOfEntry.get(entry) ?? Number.MAX_SAFE_INTEGER)
        : Number.MAX_SAFE_INTEGER
    }
  }, [selectedWorkflow, rawWorkflowData, fieldMetaMap])

  const getFieldLabel = useCallback(
    (key: string) => {
      if (!key) return ''
      const meta = resolveFieldMeta(fieldMetaMap, key)
      if (meta?.label && meta.label.trim()) {
        return localizeRequestFieldLabel(i18n, meta.label.trim())
      }
      return localizeRequestFieldLabel(i18n, key)
    },
    [fieldMetaMap, i18n],
  )

  const processingProcesses = requestStore((state) => state.processingProcesses)
  const isAutoOpenedRequest = requestStore((state) => state.isAutoOpenedRequest)
  const kanbanMissingFieldIds = requestStore(
    (state) => state.kanbanMissingFieldIds,
  )
  const matchingProc = useMemo(() => {
    return processingProcesses.find(
      (p) =>
        String(p.processId || p.id) ===
        String(selectedItem?.processId || selectedItem?.id),
    )
  }, [processingProcesses, selectedItem])

  const resolvedAgentData = useMemo(() => {
    let data = agentData
    if (!data || (typeof data === 'object' && Object.keys(data).length === 0)) {
      data =
        selectedItem?._agentResponse ||
        selectedItem?.agentResponse ||
        selectedItem?._agentData?.[0] ||
        matchingProc?.agentResponse ||
        matchingProc?._agentResponse
    }
    if (typeof data === 'string') {
      try {
        data = JSON.parse(data)
      } catch {}
    }
    if (data && typeof data === 'object') {
      let merged = { ...data }
      if (merged._agentResponse) {
        if (typeof merged._agentResponse === 'string') {
          try {
            merged = { ...merged, ...JSON.parse(merged._agentResponse) }
          } catch {}
        } else if (typeof merged._agentResponse === 'object') {
          merged = { ...merged, ...merged._agentResponse }
        }
      }
      if (merged.agentResponse) {
        if (typeof merged.agentResponse === 'string') {
          try {
            merged = { ...merged, ...JSON.parse(merged.agentResponse) }
          } catch {}
        } else if (typeof merged.agentResponse === 'object') {
          merged = { ...merged, ...merged.agentResponse }
        }
      }
      return merged
    }
    return {}
  }, [agentData, selectedItem, matchingProc])

  // The Agent node that writes the invoice result, for the run row under the cards.
  const apAgentBlock = useMemo(
    () =>
      extractBlocks(rawWorkflowData || selectedWorkflow).find(
        isApResultAgentBlock,
      ),
    [rawWorkflowData, selectedWorkflow],
  )

  const resolvedInstanceId = useMemo(() => {
    return String(
      selectedItem?.workflowInstanceId ||
        selectedItem?.instanceId ||
        processId ||
        '',
    )
  }, [selectedItem, processId])

  const isAgentProcessing =
    isProcessing === undefined
      ? !!matchingProc || selectedItem?.isProcessing
      : isProcessing

  const hasExtractedValues = Boolean(
    formModel && Object.values(formModel).some(hasMeaningfulScalarValue),
  )
  const extraction = {
    createdAt: selectedItem?.createdAtUtc || selectedItem?.createdAt,
    hasDecision: Boolean(
      apAgentBlock &&
      resolvedAgentData?.decision &&
      !isNonInvoiceDecision(resolvedAgentData.decision) &&
      !selectedItem?.completedAtUtc,
    ),
    hasValues: hasExtractedValues,
  }
  // Ticks only while waiting, so the wait ends on its own.
  const extractionNow = useNowTicker(
    isAwaitingExtraction({ ...extraction, now: Date.now() }),
  )
  // Still busy while the verdict is in but the invoice's values are not.
  const isCurrentlyProcessing =
    isAgentProcessing ||
    isAwaitingExtraction({ ...extraction, now: extractionNow })

  const poSourceType = useMemo(() => {
    const poRow = getPoRowObj(
      resolvedAgentData || agentData,
      selectedItem,
      matchingProc,
    )
    if (poRow?.source) return String(poRow.source).trim()
    if (poRow?.source_type) return String(poRow.source_type).trim()
    if (poRow?.sourceType) return String(poRow.sourceType).trim()

    const getSourceFromObj = (obj: any) => {
      if (!obj) return null
      if (typeof obj === 'object') {
        if (obj.source_type || obj.sourceType || obj.source)
          return obj.source_type || obj.sourceType || obj.source
        if (obj.agentResponse && typeof obj.agentResponse === 'object') {
          return (
            obj.agentResponse.source_type ||
            obj.agentResponse.sourceType ||
            obj.agentResponse.source ||
            null
          )
        }
        if (obj._agentResponse && typeof obj._agentResponse === 'object') {
          return (
            obj._agentResponse.source_type ||
            obj._agentResponse.sourceType ||
            obj._agentResponse.source ||
            null
          )
        }
        return null
      }
      if (typeof obj === 'string') {
        try {
          const parsed = JSON.parse(obj)
          if (parsed && typeof parsed === 'object')
            return (
              parsed.source_type || parsed.sourceType || parsed.source || null
            )
        } catch {}
      }
      return null
    }

    const candidates = [
      resolvedAgentData,
      agentData,
      agentData?._agentResponse,
      agentData?.agentResponse,
      selectedItem,
      selectedItem?._agentResponse,
      selectedItem?.agentResponse,
      matchingProc,
      matchingProc?.agentResponse,
      matchingProc?._agentResponse,
    ]

    for (const cand of candidates) {
      const src = getSourceFromObj(cand)
      if (src) return String(src).trim()
    }
    return ''
  }, [agentData, selectedItem, matchingProc])

  const poSourceLabel = useMemo(() => {
    const norm = poSourceType.toLowerCase()
    if (
      norm === 'hana_cloud' ||
      norm === 'hana cloud' ||
      norm.includes('hana') ||
      norm.includes('sap')
    ) {
      return 'SAP'
    }
    return 'PO Master'
  }, [poSourceType])

  const isScanning = useMemo(() => {
    const hasData =
      formModel &&
      Object.keys(formModel).length > 0 &&
      Object.values(formModel).some(hasMeaningfulScalarValue)
    return !!isCurrentlyProcessing && !hasData
  }, [isCurrentlyProcessing, formModel])

  const isRequestCompleted = useMemo(() => {
    const rawStatus = String(
      selectedItem?.status ||
        selectedItem?.workflowStatus ||
        selectedItem?.stage ||
        agentData?.status ||
        '',
    )
      .toLowerCase()
      .trim()

    const hasCompletedAt = Boolean(
      selectedItem?.completedAtUtc ||
      agentData?.completedAtUtc ||
      matchingProc?.completedAtUtc ||
      selectedItem?.completedAt ||
      agentData?.completedAt,
    )

    return (
      hasCompletedAt ||
      rawStatus === 'completed' ||
      rawStatus === 'approved' ||
      rawStatus === 'paid' ||
      rawStatus === 'closed' ||
      rawStatus === 'done' ||
      props.isCompleted === true ||
      selectedItem?.isCompleted === true ||
      Boolean(agentData?.paymentStatus) ||
      Boolean(agentData?.payment_status)
    )
  }, [selectedItem, agentData, matchingProc, props.isCompleted])

  const formattedPaymentSyncTime = useMemo(() => {
    const rawDate =
      selectedItem?.completedAtUtc ||
      agentData?.completedAtUtc ||
      matchingProc?.completedAtUtc ||
      selectedItem?.completedAt ||
      agentData?.completedAt ||
      agentData?.paymentSyncTime

    return formatPaymentSyncTime(rawDate)
  }, [selectedItem, agentData, matchingProc])

  // Last card of a finished request: the End step it reached ("Force Closed"),
  // and "Paid" / "Synced" / an ERP name only when the agent data says so.
  const completionCard = useMemo(
    () =>
      getCompletionCard({
        agentData,
        stage: selectedItem?.stage,
        stageType: selectedItem?.stageType,
      }),
    [agentData, selectedItem?.stage, selectedItem?.stageType],
  )

  const getFieldScore = (key: string) => {
    const metaLabel = resolveFieldMeta(fieldMetaMap, key)?.label
    const canonicalLabel = getCanonicalFieldLabel(key)

    const normalizeName = (name: string) => {
      const normalized = name.toLowerCase().trim()
      if (
        normalized === 'vendor name' ||
        normalized === 'supplier name' ||
        normalized === 'supplier' ||
        normalized === 'vendor'
      ) {
        return 'supplier name'
      }
      if (
        normalized === 'total due' ||
        normalized === 'invoice amount' ||
        normalized === 'invoice value' ||
        normalized === 'amount' ||
        normalized === 'total amount'
      ) {
        return 'total due'
      }
      if (
        normalized === 'invoice number' ||
        normalized === 'invoice no' ||
        normalized === 'invoice no.'
      ) {
        return 'invoice number'
      }
      return normalized
    }

    const candidateKeys = [key]
    if (metaLabel) candidateKeys.push(metaLabel)
    if (canonicalLabel) candidateKeys.push(canonicalLabel)
    const cleanKeys = candidateKeys.map(normalizeName)

    const matchingFields =
      (resolvedAgentData || agentData)?.debug?.[
        'Side-by-side Field Matching'
      ] || []
    for (const field of matchingFields) {
      if (field?.Field && cleanKeys.includes(normalizeName(field.Field))) {
        return Number(field.Score)
      }
    }
    return undefined
  }

  const getFieldPoValue = (key: string) => {
    const metaLabel = resolveFieldMeta(fieldMetaMap, key)?.label
    const canonicalLabel = getCanonicalFieldLabel(key)
    const normKey = String(key || '')
      .toLowerCase()
      .trim()
    const allNorms = [
      normKey,
      String(metaLabel || '')
        .toLowerCase()
        .trim(),
      String(canonicalLabel || '')
        .toLowerCase()
        .trim(),
    ]
    if (
      allNorms.some(
        (n) =>
          n.includes('invoice amount') ||
          n.includes('invoice date') ||
          n.includes('invoice number') ||
          n.includes('invoice no') ||
          n === 'invoice_amount' ||
          n === 'invoice_date' ||
          n === 'invoice_no' ||
          n === 'invoice_number',
      )
    ) {
      return undefined
    }

    const poRow = getPoRowObj(
      resolvedAgentData || agentData,
      selectedItem,
      matchingProc,
    )
    const candidateKeys = [key]
    if (metaLabel) candidateKeys.push(metaLabel)
    if (canonicalLabel) candidateKeys.push(canonicalLabel)

    for (const cand of candidateKeys) {
      const valFromPoRow = getValueFromPoRow(poRow, cand)
      if (
        valFromPoRow !== undefined &&
        valFromPoRow !== null &&
        valFromPoRow !== ''
      ) {
        return valFromPoRow
      }
    }

    const normalizeName = (name: string) => {
      const normalized = name.toLowerCase().trim()
      if (
        normalized === 'vendor name' ||
        normalized === 'supplier name' ||
        normalized === 'supplier' ||
        normalized === 'vendor'
      ) {
        return 'supplier name'
      }
      if (
        normalized === 'total due' ||
        normalized === 'po amount' ||
        normalized === 'po_amount' ||
        normalized === 'amount' ||
        normalized === 'total amount'
      ) {
        return 'po amount'
      }
      if (
        normalized === 'po number' ||
        normalized === 'po no' ||
        normalized === 'po no.' ||
        normalized === 'po_number' ||
        normalized === 'po_no'
      ) {
        return 'po number'
      }
      if (normalized === 'po date' || normalized === 'po_date') {
        return 'po date'
      }
      return normalized
    }

    const cleanKeys = candidateKeys.map(normalizeName)

    const matchingFields =
      (resolvedAgentData || agentData)?.debug?.[
        'Side-by-side Field Matching'
      ] || []
    for (const field of matchingFields) {
      if (field?.Field && cleanKeys.includes(normalizeName(field.Field))) {
        return field['PO Value']
      }
    }
    return undefined
  }

  const getFieldInvoiceValue = (key: string) => {
    const metaLabel = resolveFieldMeta(fieldMetaMap, key)?.label
    const canonicalLabel = getCanonicalFieldLabel(key)
    const normalizeName = (name: string) => {
      const normalized = name.toLowerCase().trim()
      if (
        normalized === 'vendor name' ||
        normalized === 'supplier name' ||
        normalized === 'supplier' ||
        normalized === 'vendor'
      ) {
        return 'supplier name'
      }
      if (
        normalized === 'total due' ||
        normalized === 'invoice amount' ||
        normalized === 'invoice value' ||
        normalized === 'amount' ||
        normalized === 'total amount'
      ) {
        return 'total due'
      }
      if (
        normalized === 'invoice number' ||
        normalized === 'invoice no' ||
        normalized === 'invoice no.'
      ) {
        return 'invoice number'
      }
      return normalized
    }

    const candidateKeys = [key]
    if (metaLabel) candidateKeys.push(metaLabel)
    if (canonicalLabel) candidateKeys.push(canonicalLabel)
    const cleanKeys = candidateKeys.map(normalizeName)

    const matchingFields =
      (resolvedAgentData || agentData)?.debug?.[
        'Side-by-side Field Matching'
      ] || []
    for (const field of matchingFields) {
      if (field?.Field && cleanKeys.includes(normalizeName(field.Field))) {
        return field['Invoice Value']
      }
    }
    return undefined
  }

  const glValidationDisplay = useMemo(
    () =>
      hasGlValidationData(agentData) ? getGlValidationDisplay(agentData) : null,
    [agentData],
  )
  const backOrder = useMemo(() => {
    if (isFourthItem) {
      return {
        detected: true,
        missing_qty_by_item: [
          {
            amount: 1050.0,
            description: 'Office Chair - Ergonomic',
            invoice_qty: 3,
            po_line_id: '1',
            po_qty: 10,
            price: 150.0,
            reason: 'SHORT_SHIP',
            remaining: 7,
          },
        ],
        previous_id: ['MSP-REQ-55'],
        recommendation: 'WAIT_FOR_BALANCE',
      }
    }
    return agentData?.back_order || agentData?.backorder
  }, [agentData, isFourthItem])

  const backOrderDisplay = useMemo(() => {
    if (isFourthItem) {
      return {
        status: 'Detected',
        statusType: 'warning' as const,
        value: '1 item affected',
      }
    }
    return hasBackOrderData(agentData) ? getBackOrderDisplay(agentData) : null
  }, [agentData, isFourthItem])
  const paymentTermsDisplay = useMemo(() => {
    const terms = extractPaymentTerms(selectedItem, agentData, formModel)
    const dueDate = extractDueDate(selectedItem, agentData, formModel)
    return computeDueDateInfo(selectedItem, terms, dueDate, formModel)
  }, [selectedItem, agentData, formModel])
  const matterValidationDisplay = useMemo(
    () =>
      hasMatterValidationData(agentData)
        ? getMatterValidationDisplay(agentData)
        : null,
    [agentData],
  )
  const supplierValidationDisplay = useMemo(
    () => getSupplierValidationDisplay(agentData, formModel),
    [agentData, formModel],
  )
  const showGlValidation = useMemo(
    () => hasGlValidationData(agentData),
    [agentData],
  )
  const receiptMatching = useMemo(
    () => receiptMatchingOf(agentData),
    [agentData],
  )
  const { resultLabel: receiptLabel } = useReceiptLabels()
  const matterLabel = useMatterLabel()
  const showBackOrder = useMemo(
    () => isFourthItem || hasBackOrderData(agentData),
    [agentData, isFourthItem],
  )
  const showMatterValidation = useMemo(
    () => hasMatterValidationData(agentData),
    [agentData],
  )
  const analysisCardCount =
    3 +
    (showGlValidation ? 1 : 0) +
    (receiptMatching ? 1 : 0) +
    1 + // Either Back Order or Payment Terms is always shown
    (showMatterValidation ? 1 : 0)

  const [activeTab, setActiveTab] = useState('summary')
  const [activeDetailView, setActiveDetailView] = useState<string | null>(null)
  const [expandedLedgerKeys, setExpandedLedgerKeys] = useState<
    Record<string, boolean>
  >({})

  useEffect(() => {
    if (!kanbanMissingFieldIds?.length) return
    setActiveTab('summary')
    const timer = window.setTimeout(() => {
      const target = kanbanMissingFieldIds
        .map((id) =>
          document.querySelector(`[data-field-id="${CSS.escape(id)}"]`),
        )
        .find((node) => node instanceof HTMLElement)
      if (target instanceof HTMLElement) {
        target.scrollIntoView({ behavior: 'smooth', block: 'center' })
      }
    }, 280)
    return () => window.clearTimeout(timer)
  }, [kanbanMissingFieldIds])

  // Document ID resolver
  const docId = useMemo(() => {
    const rawId =
      resolvedInstanceId ||
      selectedItem?.workflowInstanceId ||
      selectedItem?.instanceId ||
      processId
    if (!rawId || String(rawId) === 'NaN') {
      return String(selectedItem?.id || '')
    }
    return String(rawId)
  }, [resolvedInstanceId, selectedItem, processId])

  // Supplier Name resolver
  const supplierName = useMemo(() => {
    const name =
      formModel?.['Supplier Name'] ||
      formModel?.['Vendor Name'] ||
      formModel?.['SupplierName'] ||
      formModel?.['VendorName'] ||
      formModel?.['Supplier'] ||
      formModel?.['Vendor'] ||
      agentData?.po_row?.['Vendor Name'] ||
      ''
    return String(name).trim() || 'the supplier'
  }, [formModel, agentData])

  // Supplier Verification Check State
  const [supplierCheckState, setSupplierCheckState] = useState<{
    data?: any
    status: 'not_run' | 'pending' | 'complete'
  }>(() => {
    if (!docId) return { status: 'not_run' }
    const db = getMockDB()
    return db.documents[docId]?.supplierVerification || { status: 'not_run' }
  })

  // Synchronize state when document ID changes
  useEffect(() => {
    if (!docId) return
    const db = getMockDB()
    setSupplierCheckState(
      db.documents[docId]?.supplierVerification || { status: 'not_run' },
    )
  }, [docId])

  // Tab sync for external updates (e.g. cross-tab events)
  useEffect(() => {
    const handleStorageChange = () => {
      if (!docId) return
      const db = getMockDB()
      setSupplierCheckState(
        db.documents[docId]?.supplierVerification || { status: 'not_run' },
      )
    }
    window.addEventListener('storage', handleStorageChange)
    return () => window.removeEventListener('storage', handleStorageChange)
  }, [docId])

  // Supplier Verification Handler
  const handleVerifySupplierClick = async () => {
    if (!docId) return
    try {
      const realResult = {
        status: supplierValidationDisplay.status,
        statusType: supplierValidationDisplay.statusType,
        value: supplierValidationDisplay.value,
      }

      setSupplierCheckState({ status: 'pending' })

      const result = await startSupplierVerification(docId, realResult)

      setSupplierCheckState({
        data: result,
        status: 'complete',
      })

      showToast({
        message: t`Supplier verification completed: ${result.value}`,
        variant: 'success',
      })
    } catch (error: any) {
      setSupplierCheckState({ status: 'not_run' })
      showToast({
        message:
          error?.message || t`Verification failed. 1 credit has been refunded.`,
        variant: 'error',
      })
    }
  }

  const poVal = useMemo(() => {
    return (
      formModel?.['PO Number'] ||
      formModel?.['PO No'] ||
      formModel?.['po_number'] ||
      formModel?.['poNumber'] ||
      formModel?.['po_no'] ||
      formModel?.['pono'] ||
      formModel?.['Purchase Order'] ||
      formModel?.['RXwLGHILLrreMmRqlk9mj']
    )
  }, [formModel])

  const invoiceSummary = useMemo(() => {
    const invoiceHeader =
      agentData?.['Extracted Invoice JSON']?.invoice_header || {}
    const amount = firstPlaygroundValue(
      formModel?.['Invoice Amount'],
      formModel?.['Total Due'],
      formModel?.['Total'],
      formModel?.['invoice_amount'],
      formModel?.['total_amount'],
      invoiceHeader?.['Invoice Amount'],
      invoiceHeader?.['Total Due'],
      invoiceHeader?.['Total'],
      invoiceHeader?.['invoice_amount'],
      invoiceHeader?.['total_amount'],
      selectedItem?.totalAmount,
      selectedItem?.amount,
    )
    const vendor = firstPlaygroundValue(
      formModel?.['Supplier Name'],
      formModel?.['Vendor Name'],
      formModel?.['SupplierName'],
      formModel?.['VendorName'],
      formModel?.['Supplier'],
      formModel?.['Vendor'],
      invoiceHeader?.['Supplier Name'],
      invoiceHeader?.['Vendor Name'],
      invoiceHeader?.['Supplier'],
      invoiceHeader?.['Vendor'],
      agentData?.po_row?.['Vendor Name'],
      selectedItem?.vendor,
      supplierName === 'the supplier' ? '' : supplierName,
    )
    return {
      amount: toPlaygroundAmount(amount),
      currency: toPlaygroundString(
        firstPlaygroundValue(
          formModel?.['Currency'],
          invoiceHeader?.['Currency'],
          selectedItem?.currency,
        ),
        'USD',
      ),
      invoiceNumber: toPlaygroundString(
        firstPlaygroundValue(
          formModel?.['Invoice Number'],
          formModel?.['Invoice No'],
          formModel?.['invoice_number'],
          formModel?.['invoice_no'],
          invoiceHeader?.['Invoice Number'],
          invoiceHeader?.['Invoice No'],
          invoiceHeader?.['invoice_number'],
          invoiceHeader?.['invoice_no'],
          selectedItem?.invoiceNumber,
        ),
      ),
      poNumber: toPlaygroundString(
        firstPlaygroundValue(
          poVal,
          selectedItem?.purchaseOrderNumber,
          selectedItem?.poNumber,
        ),
      ),
      requestNo: toPlaygroundString(
        firstPlaygroundValue(
          selectedItem?.requestNo,
          selectedItem?.reqNo,
          selectedItem?.transactionId,
          selectedItem?.processId,
        ),
      ),
      vendor: toPlaygroundString(vendor),
    }
  }, [agentData, formModel, poVal, selectedItem, supplierName])

  const apiPlaygroundContext = useMemo<ApiPlaygroundContext>(() => {
    const document = invoiceSummary

    return {
      endpoints: [
        {
          apiPath: `/api/v6/requests/${document.requestNo || 'REQ-1'}`,
          description:
            'Retrieve full metadata and extracted data for a specific request.',
          id: 'get_request',
          method: 'GET',
          requestPayload: null,
          responsePayload: {
            data: document,
            success: true,
          },
          title: 'Get Request Details',
        },
        {
          apiPath: `/api/v6/requests/${document.requestNo || 'REQ-1'}/move-next`,
          description:
            'Approve and transition the specified request to the next step in its workflow.',
          id: 'move_next',
          method: 'POST',
          requestPayload: {
            action: 'approve',
            comments: 'Verified automatically.',
          },
          responsePayload: {
            message: 'Request successfully moved to the next stage.',
            nextStage: 'Manager Approval',
            success: true,
            transactionId: document.requestNo || 'REQ-1',
          },
          title: 'Move to Next Stage',
        },
      ],
    }
  }, [invoiceSummary])

  const setPlaygroundContext = usePlaygroundStore((state) => state.setContext)
  useEffect(() => {
    setPlaygroundContext(apiPlaygroundContext)
    return () => setPlaygroundContext(null)
  }, [apiPlaygroundContext, setPlaygroundContext])

  const [activeBackOrderTab, setActiveBackOrderTab] =
    useState<string>('current')
  const [selectedFile, setSelectedFile] = useState<any>(null)

  useEffect(() => {
    console.log('=== OVERVIEW COMPONENT RENDER ===')
    console.log('formModel:', formModel)
    console.log('allowedLabels:', allowedLabels)
  }, [formModel, allowedLabels])
  const {
    data: attachmentData,
    hasFetched: attachmentsFetched,
    refetch: refetchAttachments,
  } = useAttachments(workflowId, resolvedInstanceId, true)
  const attachedItemIds = useMemo(
    () =>
      new Set(
        (attachmentData || [])
          .map((file) => String(file.itemId ?? file.id ?? ''))
          .filter(Boolean),
      ),
    [attachmentData],
  )
  const {
    data: commentsData,
    isLoading: isLoadingComments,
    refetch: refetchComments,
  } = useComments(workflowId, resolvedInstanceId, true)

  const [lineItems, setLineItems] = useState<any[]>([])
  const isInternalLineItemSyncRef = useRef(false)
  const [appliedFieldSuggestions, setAppliedFieldSuggestions] = useState<
    Record<string, boolean>
  >(() => loadAppliedSuggestions(selectedItem, docId))

  useEffect(() => {
    isInternalLineItemSyncRef.current = false
    setAppliedFieldSuggestions(loadAppliedSuggestions(selectedItem, docId))
  }, [
    docId,
    selectedItem?.id,
    selectedItem?.requestNo,
    selectedItem?.reqNo,
    selectedItem?.transactionId,
  ])

  const handleApplySuggestion = useCallback(
    (key: string, appliedVal?: unknown) => {
      const displayLabel = getFieldLabel(key)
      const valToSave =
        appliedVal !== undefined && appliedVal !== null
          ? appliedVal
          : getFieldPoValue(key)

      setAppliedFieldSuggestions((prev) => {
        const next = {
          ...prev,
          [key]: true,
          [key.toLowerCase().trim()]: true,
          ...(displayLabel
            ? {
                [displayLabel]: true,
                [displayLabel.toLowerCase().trim()]: true,
              }
            : {}),
        }
        saveAppliedSuggestions(selectedItem, docId, next)
        return next
      })

      if (valToSave !== undefined && valToSave !== null) {
        saveAppliedValues(selectedItem, docId, {
          [key]: valToSave,
          [key.toLowerCase().trim()]: valToSave,
          ...(displayLabel
            ? {
                [displayLabel]: valToSave,
                [displayLabel.toLowerCase().trim()]: valToSave,
              }
            : {}),
        })

        const nextModel = { ...(formModel || {}) }
        updateValueInStructure(nextModel, key, valToSave)
        if (displayLabel) {
          updateValueInStructure(nextModel, displayLabel, valToSave)
        }
        setFormModel?.(nextModel)
      }
    },
    [
      selectedItem,
      docId,
      getFieldLabel,
      getFieldPoValue,
      formModel,
      setFormModel,
    ],
  )

  useEffect(() => {
    const appliedValues = loadAppliedValues(selectedItem, docId)
    if (appliedValues && Object.keys(appliedValues).length > 0) {
      setFormModel?.((prev: any) => {
        let changed = false
        const next = { ...prev }
        Object.entries(appliedValues).forEach(([k, v]) => {
          if (v !== undefined && v !== null && v !== '') {
            const matchingKey = Object.keys(next).find(
              (ck) => ck.toLowerCase().trim() === k.toLowerCase().trim(),
            )
            const targetKey = matchingKey || k
            const currentVal =
              next[targetKey] &&
              typeof next[targetKey] === 'object' &&
              'Invoice Value' in next[targetKey]
                ? next[targetKey]['Invoice Value']
                : next[targetKey]
            if (currentVal !== v) {
              updateValueInStructure(next, targetKey, v)
              changed = true
            }
          }
        })
        return changed ? next : prev
      })
    }
  }, [docId, selectedItem?.transactionId, selectedItem?.id, setFormModel])

  const handleDismissSuggestion = useCallback(
    (key: string) => {
      const displayLabel = getFieldLabel(key)
      setAppliedFieldSuggestions((prev) => {
        const next = {
          ...prev,
          [key]: true,
          [key.toLowerCase().trim()]: true,
          ...(displayLabel
            ? {
                [displayLabel]: true,
                [displayLabel.toLowerCase().trim()]: true,
              }
            : {}),
        }
        saveAppliedSuggestions(selectedItem, docId, next)
        return next
      })
    },
    [selectedItem, docId, getFieldLabel],
  )

  const lineItemsTable = useMemo(
    () => findPreferredLineItemsTable(fieldMetaMap, formModel || {}),
    [fieldMetaMap, formModel],
  )

  const tableFieldKey = lineItemsTable?.label ?? null

  // --- PO Line Items Setup ---
  const parsedFormData = useMemo(() => {
    return getParsedFormData(selectedItem)
  }, [selectedItem])

  const poLineItemsKey = useMemo(() => {
    const isPoKey = (k: string) => {
      const lk = k.toLowerCase()
      return (
        (lk.includes('po') && lk.includes('item')) ||
        (lk.includes('po') && lk.includes('line')) ||
        lk === 'po_line_items' ||
        lk === 'polineitems'
      )
    }
    let key = formModel ? Object.keys(formModel).find(isPoKey) : null
    if (key) return key

    if (parsedFormData) {
      key = Object.keys(parsedFormData).find(isPoKey)
    }
    return key || null
  }, [formModel, parsedFormData])

  const rawPoLineItems = useMemo(() => {
    // 1. Check po_row in agentData / selectedItem / matchingProc FIRST (ERP Purchase Order data)
    const poRow = getPoRowObj(
      resolvedAgentData || agentData,
      selectedItem,
      matchingProc,
    )
    if (poRow && typeof poRow === 'object') {
      const lineItemCandidates = [
        poRow['PO Line Item Mapped'],
        poRow['po_line_item_mapped'],
        poRow['po_line_items'],
        poRow['PO Line Items'],
        poRow['line_items'],
        poRow['po_items'],
        poRow['items'],
      ]
      for (const cand of lineItemCandidates) {
        if (Array.isArray(cand) && cand.length > 0) return cand
        if (typeof cand === 'string') {
          try {
            const parsed = JSON.parse(cand)
            if (Array.isArray(parsed) && parsed.length > 0) return parsed
          } catch {}
        }
      }
    }

    // 2. Check agentData / selectedItem directly for PO line items
    const agentCandidates = [
      agentData?.po_line_items,
      agentData?.po_items,
      agentData?.po_row?.['PO Line Item Mapped'],
      selectedItem?.po_line_items,
      selectedItem?.po_items,
      selectedItem?.po_row?.['PO Line Item Mapped'],
    ]
    for (const cand of agentCandidates) {
      if (Array.isArray(cand) && cand.length > 0) return cand
      if (typeof cand === 'string') {
        try {
          const parsed = JSON.parse(cand)
          if (Array.isArray(parsed) && parsed.length > 0) return parsed
        } catch {}
      }
    }

    // 3. Fallback to formModel / parsedFormData ONLY if explicitly a PO table key (NOT the generic invoice lineItemsTable)
    if (poLineItemsKey && poLineItemsKey !== tableFieldKey) {
      let val = formModel ? formModel[poLineItemsKey] : undefined
      if (val === undefined && parsedFormData) {
        val = parsedFormData[poLineItemsKey]
      }
      if (Array.isArray(val) && val.length > 0) return val
      if (typeof val === 'string') {
        try {
          const parsed = JSON.parse(val)
          if (Array.isArray(parsed) && parsed.length > 0) return parsed
        } catch {}
      }
    }

    return []
  }, [
    agentData,
    selectedItem,
    matchingProc,
    poLineItemsKey,
    tableFieldKey,
    formModel,
    parsedFormData,
  ])

  const poColMap = useMemo(() => {
    return getPoTableColumnsMapping(
      selectedWorkflow?.formJson || formDefinition,
    )
  }, [selectedWorkflow, formDefinition])

  const poLineItems = useMemo(() => {
    return rawPoLineItems.map((item: any, idx: number) => {
      const mappedItem: any = {
        _id: item._id || item.id || `po-li-${idx}`,
      }

      Object.entries(item).forEach(([k, v]) => {
        if (k === '_id' || k === '_localFileUrl' || k === 'localUrl') return
        const rawLabel = poColMap.get(k) || FALLBACK_PO_COLS_MAP[k] || k
        const label = normalizeColumnLabel(rawLabel)
        if (
          mappedItem[label] === undefined ||
          mappedItem[label] === null ||
          mappedItem[label] === ''
        ) {
          mappedItem[label] = v
        } else if (v !== undefined && v !== null && v !== '') {
          mappedItem[label] = v
        }
      })

      // Ensure standard core fields are populated from item fallbacks
      if (!mappedItem.Line && !mappedItem['Line No']) {
        const lineVal =
          item.Line ??
          item['Line No'] ??
          item['Item Number'] ??
          item.item_no ??
          idx + 1
        mappedItem.Line = lineVal
        mappedItem['Line No'] = lineVal
      }

      if (!mappedItem.Description) {
        mappedItem.Description =
          item.Description ||
          item.description ||
          item['Material Description'] ||
          item.material_description ||
          item['Item Description'] ||
          ''
      }

      if (
        mappedItem.Qty === undefined ||
        mappedItem.Qty === null ||
        mappedItem.Qty === ''
      ) {
        mappedItem.Qty =
          item.Qty ??
          item.quantity ??
          item['Order Quantity'] ??
          item.order_quantity ??
          ''
      }

      if (
        mappedItem.Price === undefined ||
        mappedItem.Price === null ||
        mappedItem.Price === ''
      ) {
        mappedItem.Price =
          item.Price ??
          item.rate ??
          item['Net Price'] ??
          item.net_price ??
          item['Unit Cost'] ??
          ''
      }

      if (!mappedItem.UOM) {
        mappedItem.UOM =
          item.UOM ||
          item.uom ||
          item['Unit of Measure'] ||
          item.unit_of_measure ||
          ''
      }

      if (
        !mappedItem.Amount ||
        mappedItem.Amount === '0' ||
        mappedItem.Amount === '0.00'
      ) {
        mappedItem.Amount =
          item.Amount ??
          item.amount ??
          item['Net Value'] ??
          item.net_value ??
          item.line_amount ??
          ''
      }

      // Auto-calculate Amount if missing or zero
      if (
        !mappedItem.Amount ||
        mappedItem.Amount === '0' ||
        mappedItem.Amount === '0.00'
      ) {
        const q = Number.parseFloat(
          String(mappedItem.Qty || '').replace(/[^0-9.-]+/g, ''),
        )
        const p = Number.parseFloat(
          String(mappedItem.Price || '').replace(/[^0-9.-]+/g, ''),
        )
        if (!Number.isNaN(q) && !Number.isNaN(p) && q > 0 && p > 0) {
          mappedItem.Amount = (q * p).toFixed(2)
        }
      }

      // Purge any score properties from PO line items
      delete mappedItem.Score
      delete mappedItem.score
      delete mappedItem['Line Score']
      delete mappedItem['line_score']
      delete mappedItem.matches

      return mappedItem
    })
  }, [rawPoLineItems, poColMap])

  const poDynamicColumns = useMemo(() => {
    if (!poLineItems || poLineItems.length === 0) return []
    // The PO Line Items table purpose is matching items with Invoice Line Items.
    // Display only the essential required matching columns: Line No, Description, Qty, Price, Amount.
    return ['Line No', 'Description', 'Qty', 'Price', 'Amount']
  }, [poLineItems])

  const poDynamicWidths = useMemo(() => {
    if (!poLineItems || poLineItems.length === 0) return [45, 160, 55]
    const widths: number[] = []

    const totalsByKey: Record<string, string> = {}
    poDynamicColumns.forEach((colKey: string) => {
      const normalizedKey = colKey.toLowerCase()
      if (
        normalizedKey.includes('amount') ||
        normalizedKey.includes('total') ||
        normalizedKey === 'price' ||
        normalizedKey === 'rate'
      ) {
        const total = poLineItems.reduce((sum: number, item: any) => {
          const val = item[colKey] ?? ''
          const strVal = String(val)
          const num = Number.parseFloat(strVal.replace(/[^0-9.-]+/g, ''))
          return sum + (Number.isNaN(num) ? 0 : num)
        }, 0)
        const formattedTotal = total.toLocaleString(undefined, {
          maximumFractionDigits: 2,
          minimumFractionDigits: 2,
        })
        totalsByKey[colKey] = formattedTotal
      }
    })

    poDynamicColumns.forEach((colKey: string, index: number) => {
      let maxChars = colKey.length
      if (colKey.toLowerCase().includes('line')) maxChars = 2
      if (colKey.toLowerCase() === 'uom') maxChars = 4
      poLineItems.forEach((item: any) => {
        const val = item[colKey] ?? ''
        const str = String(val)
        if (str.length > maxChars) maxChars = str.length
      })
      if (totalsByKey[colKey]) {
        if (totalsByKey[colKey].length > maxChars)
          maxChars = totalsByKey[colKey].length
      }

      const lowerKey = colKey.toLowerCase()
      if (lowerKey.includes('line') || lowerKey === 'no') {
        widths[index] = 45
      } else if (
        lowerKey.includes('desc') ||
        lowerKey.includes('item') ||
        lowerKey.includes('product') ||
        lowerKey.includes('detail')
      ) {
        widths[index] = 0
      } else if (lowerKey.includes('qty') || lowerKey.includes('quantity')) {
        widths[index] = 52
      } else if (
        lowerKey.includes('price') ||
        lowerKey.includes('rate') ||
        lowerKey.includes('cost')
      ) {
        widths[index] = 72
      } else if (lowerKey.includes('amount') || lowerKey.includes('total')) {
        widths[index] = 105
      } else if (lowerKey === 'uom' || lowerKey.includes('unit')) {
        widths[index] = 48
      } else {
        widths[index] = 75
      }
    })

    return widths
  }, [poLineItems, poDynamicColumns])

  const poScrollContainerRef = useRef<HTMLDivElement>(null)
  const [poAtEnd, setPoAtEnd] = useState(false)
  const updatePoScrollEdges = useCallback(() => {
    if (!poScrollContainerRef.current) return
    const el = poScrollContainerRef.current
    setPoAtEnd(Math.ceil(el.scrollLeft + el.clientWidth) >= el.scrollWidth - 1)
  }, [])

  useEffect(() => {
    updatePoScrollEdges()
    window.addEventListener('resize', updatePoScrollEdges)
    return () => window.removeEventListener('resize', updatePoScrollEdges)
  }, [poLineItems, poDynamicWidths, updatePoScrollEdges])

  useEffect(() => {
    console.log('=== DATA SOURCE & TABLES DEBUG ===')
    console.log('Raw formData (from API/item):', selectedItem?.formData)
    console.log('Parsed formData:', getParsedFormData(selectedItem))
    console.log('Invoice Line Items Table values:', lineItems)
    console.log('PO Line Items Table values (mapped):', poLineItems)
  }, [selectedItem, lineItems, poLineItems])

  const handlePoLineItemChange = (
    index: number,
    fieldLabel: string,
    value: any,
  ) => {
    const canonicalField = normalizeColumnLabel(fieldLabel)

    setFormModel?.((prevForm: any) => {
      const nextForm = { ...prevForm }
      if (!poLineItemsKey) return nextForm

      const val = nextForm[poLineItemsKey]
      let currentItems: any[] = []
      if (Array.isArray(val)) {
        currentItems = [...val]
      } else if (typeof val === 'string') {
        try {
          currentItems = JSON.parse(val)
        } catch {
          currentItems = []
        }
      }

      if (currentItems[index]) {
        const itemToUpdate = { ...currentItems[index] }
        let updatedAny = false
        Object.keys(itemToUpdate).forEach((k) => {
          const rawLabel = poColMap.get(k) || FALLBACK_PO_COLS_MAP[k] || k
          if (
            normalizeColumnLabel(rawLabel) === canonicalField ||
            normalizeColumnLabel(k) === canonicalField ||
            k === fieldLabel
          ) {
            itemToUpdate[k] = value
            updatedAny = true
          }
        })
        if (!updatedAny) {
          itemToUpdate[fieldLabel] = value
        }
        currentItems[index] = itemToUpdate
      }

      nextForm[poLineItemsKey] = currentItems
      return nextForm
    })
  }

  const handleAddPoItem = () => {
    setFormModel?.((prevForm: any) => {
      const nextForm = { ...prevForm }
      if (!poLineItemsKey) return nextForm

      const val = nextForm[poLineItemsKey]
      let currentItems: any[] = []
      if (Array.isArray(val)) {
        currentItems = [...val]
      } else if (typeof val === 'string') {
        try {
          currentItems = JSON.parse(val)
        } catch {
          currentItems = []
        }
      }

      const newItem: any = {}
      poColMap.forEach((_, colId) => {
        newItem[colId] = ''
      })
      Object.keys(FALLBACK_PO_COLS_MAP).forEach((colId) => {
        newItem[colId] = ''
      })

      currentItems.push(newItem)
      nextForm[poLineItemsKey] = currentItems
      return nextForm
    })
  }

  const handleRemovePoItem = (indexToRemove: number) => {
    setFormModel?.((prevForm: any) => {
      const nextForm = { ...prevForm }
      if (!poLineItemsKey) return nextForm

      const val = nextForm[poLineItemsKey]
      let currentItems: any[] = []
      if (Array.isArray(val)) {
        currentItems = [...val]
      } else if (typeof val === 'string') {
        try {
          currentItems = JSON.parse(val)
        } catch {
          currentItems = []
        }
      }

      const updated = currentItems.filter((_, idx) => idx !== indexToRemove)
      nextForm[poLineItemsKey] = updated
      return nextForm
    })
  }

  const [activeHighlightTerm, setActiveHighlightTerm] = useState<string | null>(
    null,
  )
  const [focusRequestId, setFocusRequestId] = useState(0)

  const activeHighlightColors = useMemo(() => {
    if (!activeHighlightTerm) return undefined
    const map: Record<string, string> = {
      [activeHighlightTerm]: 'var(--primary-9)',
    }
    for (const variant of getFieldSearchVariantStrings(activeHighlightTerm)) {
      map[variant] = 'var(--primary-9)'
    }
    return map
  }, [activeHighlightTerm])

  const handleFieldFocus = (value: any, _fieldKey?: string) => {
    let resolved = value
    if (resolved && typeof resolved === 'object') {
      if ('Invoice Value' in resolved) {
        resolved = resolved['Invoice Value']
      } else if ('value' in resolved) {
        resolved = resolved.value
      } else if ('name' in resolved) {
        resolved = resolved.name
      }
    }
    const stringVal = String(resolved || '').trim()
    if (stringVal && stringVal !== '-') {
      setActiveHighlightTerm(stringVal)
      setFocusRequestId((prev) => prev + 1)
    } else {
      setActiveHighlightTerm(null)
    }
  }

  const [selectedText, setSelectedText] = useState<string | null>(null)
  const [menuPosition, setMenuPosition] = useState<{
    x: number
    y: number
  } | null>(null)
  const [searchFilter, setSearchFilter] = useState<string>('')

  const viewerContainerRef = useRef<HTMLDivElement>(null)
  // Slider between the document viewer and the right side (30-100 %), same as the generic request page.
  const { rightPct, setRightPct } = useRightPaneWidth()
  const [phonePane, setPhonePane] = useState<PhonePane>('details')
  const splitRowRef = useRef<HTMLDivElement>(null)
  const viewerHidden = rightPct >= RIGHT_PANE_MAX
  const dropdownRef = useRef<HTMLDivElement>(null)

  const eligibleFields = useMemo(() => {
    if (!formModel) return []
    return Object.entries(formModel)
      .filter(([key, val]) => {
        if (typeof val === 'object' && val !== null) return false
        if (typeof val === 'string') {
          const trimmed = val.trim()
          if (trimmed.startsWith('[') && trimmed.endsWith(']')) return false
          if (trimmed.startsWith('{') && trimmed.endsWith('}')) return false
        }
        if (!allowedLabels || allowedLabels.size === 0) {
          return hasMeaningfulScalarValue(val)
        }
        return allowedLabels.has(key) || hasMeaningfulScalarValue(val)
      })
      .map(([key]) => key)
  }, [formModel, allowedLabels])

  const handleMouseUp = () => {
    const selection = globalThis.getSelection()
    if (!selection) return
    const text = selection.toString().trim()
    if (!text) {
      setSelectedText(null)
      setMenuPosition(null)
      setSearchFilter('')
      return
    }

    try {
      const range = selection.getRangeAt(0)
      const rect = range.getBoundingClientRect()

      if (viewerContainerRef.current) {
        const containerRect = viewerContainerRef.current.getBoundingClientRect()
        const x = rect.left - containerRect.left
        const y = rect.bottom - containerRect.top

        // Position boundary check to keep dropdown inside the 40% PDF viewer
        const menuWidth = 224
        const menuHeight = 240
        let leftPos = x
        let topPos = y + 10

        if (leftPos + menuWidth > containerRect.width) {
          leftPos = containerRect.width - menuWidth - 8
        }
        if (leftPos < 8) {
          leftPos = 8
        }

        if (topPos + menuHeight > containerRect.height) {
          topPos = rect.top - containerRect.top - menuHeight - 10
        }
        if (topPos < 8) {
          topPos = 8
        }

        setSelectedText(text)
        setMenuPosition({ x: leftPos, y: topPos })
      }
    } catch (err) {
      console.error('Error getting selection range:', err)
    }
  }

  const handleFieldSelect = (fieldKey: string) => {
    if (selectedText) {
      handleFieldChange(fieldKey, selectedText)
    }
    setSelectedText(null)
    setMenuPosition(null)
    setSearchFilter('')
    globalThis.getSelection()?.removeAllRanges()
  }

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (
        dropdownRef.current &&
        !dropdownRef.current.contains(event.target as Node)
      ) {
        setSelectedText(null)
        setMenuPosition(null)
        setSearchFilter('')
      }
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setSelectedText(null)
        setMenuPosition(null)
        setSearchFilter('')
      }
    }

    document.addEventListener('mousedown', handleClickOutside)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('mousedown', handleClickOutside)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [])

  const rawLineItems = useMemo(() => {
    const hasMeaningfulLineData = (rows: any[]) => {
      if (!Array.isArray(rows) || rows.length === 0) return false
      return rows.some((r) => {
        if (!r || typeof r !== 'object') return false
        return Object.entries(r).some(([k, v]) => {
          if (
            k === '_id' ||
            k === '_localFileUrl' ||
            k === 'localUrl' ||
            k === 'score' ||
            k === 'Line Score' ||
            k === 'status'
          )
            return false
          const val =
            v && typeof v === 'object' && 'Invoice Value' in v
              ? (v as any)['Invoice Value']
              : v
          return (
            val !== null &&
            val !== undefined &&
            String(val).trim() !== '' &&
            String(val).trim() !== '0'
          )
        })
      })
    }

    const candidates = [
      agentData?.debug?.['Side-by-side Line Item matching'],
      agentData?.['Extracted Invoice JSON']?.['Line Item'],
      agentData?.['Extracted Invoice JSON']?.['Line Items'],
      agentData?.['Extracted Invoice JSON']?.['line_item'],
      agentData?.['Extracted Invoice JSON']?.line_items,
      agentData?.['Extracted Invoice JSON']?.invoice_items,
      agentData?.line_items,
      agentData?.invoice_items,
      selectedItem?.line_items,
      selectedItem?.invoice_items,
    ]

    const meaningfulCandidate = candidates.find((cand) =>
      hasMeaningfulLineData(cand),
    )

    if (
      lineItemsTable?.rows?.length &&
      hasMeaningfulLineData(lineItemsTable.rows)
    ) {
      if (meaningfulCandidate && Array.isArray(meaningfulCandidate)) {
        return lineItemsTable.rows.map((row: any, idx: number) => {
          const cand = meaningfulCandidate[idx] || {}
          const merged = { ...cand, ...row }
          Object.keys(cand).forEach((k) => {
            if (row[k] === undefined || row[k] === null || row[k] === '') {
              merged[k] = cand[k]
            }
          })
          return merged
        })
      }
      return lineItemsTable.rows
    }

    if (meaningfulCandidate) {
      return meaningfulCandidate
    }

    return (
      lineItemsTable?.rows ||
      candidates.find((c) => Array.isArray(c) && c.length > 0) ||
      []
    )
  }, [agentData, lineItemsTable, selectedItem])

  const tableFieldMeta = useMemo(() => {
    if (!tableFieldKey) return null
    return resolveFieldMeta(fieldMetaMap, tableFieldKey)
  }, [fieldMetaMap, tableFieldKey])

  const isDynamicTable = useMemo(() => {
    return String(tableFieldMeta?.type || '').toUpperCase() === 'DYNAMIC_TABLE'
  }, [tableFieldMeta])

  const dynamicColumns = useMemo(() => {
    if (!rawLineItems || rawLineItems.length === 0) return []

    // Standard required matching columns for Invoice Line Items:
    // Line No, Description, Qty, Price, Amount (plus UOM if present)
    const hasUom = rawLineItems.some(
      (it: any) =>
        it &&
        typeof it === 'object' &&
        (it.UOM || it.uom || it['Unit of Measure']) &&
        String(it.UOM || it.uom || it['Unit of Measure']).trim() !== '' &&
        String(it.UOM || it.uom || it['Unit of Measure']) !== '-',
    )

    if (hasUom) {
      return ['Line No', 'Description', 'Qty', 'UOM', 'Price', 'Amount']
    }

    return ['Line No', 'Description', 'Qty', 'Price', 'Amount']
  }, [rawLineItems])

  useEffect(() => {
    if (isInternalLineItemSyncRef.current) {
      isInternalLineItemSyncRef.current = false
      return
    }
    if (rawLineItems && rawLineItems.length > 0) {
      const cloned = structuredClone(rawLineItems)
      const formatted = cloned.map((item: any, idx: number) =>
        formatLineItemFields(item, idx),
      )
      setLineItems(formatted)
    } else {
      setLineItems([])
    }
  }, [rawLineItems])

  const dynamicWidths = useMemo(() => {
    if (!lineItems || lineItems.length === 0) return [45, 160, 55]
    const widths: number[] = []

    // 1. Compute totals first for amount columns
    const totalsByKey: Record<string, string> = {}
    if (isDynamicTable && dynamicColumns && lineItems) {
      dynamicColumns.forEach((colKey: string) => {
        if (
          colKey.toLowerCase().includes('amount') ||
          colKey.toLowerCase().includes('total') ||
          colKey.toLowerCase() === 'price'
        ) {
          const total = lineItems.reduce((sum: number, item: any) => {
            const val = item[colKey]?.['Invoice Value'] ?? item[colKey] ?? ''
            const strVal = String(val)
            const num = Number.parseFloat(strVal.replace(/[^0-9.-]+/g, ''))
            return sum + (Number.isNaN(num) ? 0 : num)
          }, 0)
          const formattedTotal = total.toLocaleString(undefined, {
            maximumFractionDigits: 2,
            minimumFractionDigits: 2,
          })
          totalsByKey[colKey] = formattedTotal
        }
      })
    } else if (lineItems) {
      const total = lineItems.reduce((sum: number, item: any) => {
        const val =
          item.Amount?.['Invoice Value'] ?? item.amount ?? item.Amount ?? ''
        const num = Number.parseFloat(String(val).replace(/[^0-9.-]+/g, ''))
        return sum + (Number.isNaN(num) ? 0 : num)
      }, 0)
      totalsByKey['amount'] = total.toLocaleString(undefined, {
        maximumFractionDigits: 2,
        minimumFractionDigits: 2,
      })
    }

    if (isDynamicTable && dynamicColumns) {
      dynamicColumns.forEach((colKey: string, index: number) => {
        let maxChars = colKey.length
        if (colKey.toLowerCase().includes('line')) maxChars = 2
        if (colKey.toLowerCase() === 'uom') maxChars = 4
        lineItems.forEach((item: any) => {
          const val = item[colKey]?.['Invoice Value'] ?? item[colKey] ?? ''
          const str = String(val)
          if (str.length > maxChars) maxChars = str.length
        })
        if (totalsByKey[colKey]) {
          if (totalsByKey[colKey].length > maxChars)
            maxChars = totalsByKey[colKey].length
        }

        const lowerKey = colKey.toLowerCase()
        if (lowerKey.includes('line') || lowerKey === 'no') {
          widths[index] = 45
        } else if (
          lowerKey.includes('desc') ||
          lowerKey.includes('item') ||
          lowerKey.includes('product') ||
          lowerKey.includes('detail')
        ) {
          widths[index] = 0
        } else if (lowerKey.includes('qty') || lowerKey.includes('quantity')) {
          widths[index] = 52
        } else if (
          lowerKey.includes('price') ||
          lowerKey.includes('rate') ||
          lowerKey.includes('cost')
        ) {
          widths[index] = 72
        } else if (lowerKey.includes('amount') || lowerKey.includes('total')) {
          widths[index] = 105
        } else if (lowerKey === 'uom' || lowerKey.includes('unit')) {
          widths[index] = 48
        } else {
          widths[index] = 75
        }
      })
    } else {
      const cols = ['no', 'description', 'quantity', 'rate', 'amount']
      cols.forEach((col: string, index: number) => {
        if (col === 'description') {
          widths[index] = 0
        } else if (col === 'no') {
          widths[index] = 45
        } else if (col === 'quantity') {
          widths[index] = 52
        } else if (col === 'rate') {
          widths[index] = 72
        } else if (col === 'amount') {
          widths[index] = 105
        } else {
          widths[index] = 75
        }
      })
    }
    return widths
  }, [lineItems, isDynamicTable, dynamicColumns])

  const scrollContainerRef = useRef<HTMLDivElement>(null)
  const [atEnd, setAtEnd] = useState(false)

  const updateScrollEdges = useCallback(() => {
    if (!scrollContainerRef.current) return
    const el = scrollContainerRef.current
    setAtEnd(Math.ceil(el.scrollLeft + el.clientWidth) >= el.scrollWidth - 1)
  }, [])

  useEffect(() => {
    updateScrollEdges()
    window.addEventListener('resize', updateScrollEdges)
    return () => window.removeEventListener('resize', updateScrollEdges)
  }, [lineItems, dynamicWidths, updateScrollEdges])

  const hasAnyScore = useMemo(() => {
    return lineItems.some((item: any, index: number) => {
      const matchData =
        agentData?.debug?.['Side-by-side Line Item matching']?.[index]
      const lineScore =
        matchData?.['Line Score'] ?? item['Line Score'] ?? item?.score
      return lineScore !== undefined && lineScore !== null
    })
  }, [lineItems, agentData])

  const currentScoreWidth = hasAnyScore ? LINE_ITEM_SCORE_WIDTH : 0

  const syncLineItemsToFormModel = (updatedItems: any[]) => {
    const sanitizeItems = (items: any[]) => {
      return items.map((it) => ({ ...it }))
    }
    const sanitized = sanitizeItems(updatedItems)

    setFormModel?.((prevForm: any) => {
      const nextForm = { ...prevForm }

      if (agentData?.debug?.['Side-by-side Line Item matching']) {
        if (!nextForm.debug) nextForm.debug = { ...agentData.debug }
        nextForm.debug['Side-by-side Line Item matching'] = sanitized
      }
      if (agentData?.line_items) {
        nextForm.line_items = sanitized
      }
      if (agentData?.['Extracted Invoice JSON']?.invoice_items) {
        if (!nextForm['Extracted Invoice JSON']) {
          nextForm['Extracted Invoice JSON'] = {
            ...agentData['Extracted Invoice JSON'],
          }
        }
        nextForm['Extracted Invoice JSON'].invoice_items = sanitized
      }

      if (tableFieldKey) {
        nextForm[tableFieldKey] = sanitized
      }

      return nextForm
    })
  }

  const handleLineItemChange = (
    index: number,
    fieldKey: string,
    value: any,
  ) => {
    isInternalLineItemSyncRef.current = true
    setLineItems((prev) => {
      const updated = [...prev]
      const item = { ...updated[index] }

      updateItemField(item, fieldKey, value)

      // Automatically recalculate amount if quantity or price changed
      if (fieldKey === 'quantity' || fieldKey === 'price') {
        recalculateItemAmount(item)
      }

      updated[index] = item
      syncLineItemsToFormModel(updated)
      return updated
    })
  }

  const handleAddItem = () => {
    isInternalLineItemSyncRef.current = true
    const newItem: any = {
      _id: `li-${Date.now()}-${Math.random()}`,
    }

    if (isDynamicTable) {
      dynamicColumns.forEach((col) => {
        newItem[col] = ''
      })
    } else {
      newItem.Amount = { 'Invoice Value': '' }
      newItem.amount = ''
      newItem.Description = { 'Invoice Value': '' }
      newItem.description = ''
      newItem.Price = { 'Invoice Value': '' }
      newItem.Quantity = { 'Invoice Value': '' }
      newItem.quantity = ''
      newItem.rate = ''
      newItem.total = ''
      newItem.unit_price = ''
    }

    setLineItems((prev) => {
      const updated = [...prev, newItem]
      syncLineItemsToFormModel(updated)
      return updated
    })
  }

  const handleRemoveItem = (indexToRemove: number) => {
    isInternalLineItemSyncRef.current = true
    setLineItems((prev) => {
      const updated = prev.filter((_, idx) => idx !== indexToRemove)
      syncLineItemsToFormModel(updated)
      return updated
    })
  }

  const { session } = authUserStore.getState()
  const tenantId = session?.tenantId
  const userId = session?.id

  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  const [previewRetry, setPreviewRetry] = useState(0)
  const [fileType, setFileType] = useState<string | null>(null)
  const [isViewerLoading, setIsViewerLoading] = useState(false)
  // The chosen file could not be had, so the preview has nothing to wait for.
  const [isFileMissing, setIsFileMissing] = useState(false)
  const [scale, setScale] = useState(1)
  const [scannerBounds, setScannerBounds] = useState<{
    left: number
    right: number
  }>({ left: 0, right: 0 })
  const viewerRef = useRef<any>(null)
  const pdfViewerWrapperRef = useRef<HTMLDivElement>(null)
  const lastFetchedRef = useRef<{
    itemId: string
    localUrl?: string
    repoId: string
  } | null>(null)
  // The blob address this view created for the server copy. It is released
  // when it is replaced, when the request changes and when the view unmounts,
  // not on every data refresh.
  const ownedBlobUrlRef = useRef<string | null>(null)
  // Set once the user opens a different attachment from the list.
  const userPickedFileRef = useRef(false)

  useEffect(
    () => () => {
      if (ownedBlobUrlRef.current) URL.revokeObjectURL(ownedBlobUrlRef.current)
    },
    [],
  )

  // True once the document is actually drawn in the viewer: no loading
  // skeleton (aria-busy) is left inside it and it has stayed that way briefly,
  // so the scanner does not start while the preview is still loading.
  const [isViewerReady, setIsViewerReady] = useState(false)
  useEffect(() => {
    setIsViewerReady(false)
    const wrapper = pdfViewerWrapperRef.current
    if (!previewUrl || isViewerLoading || !wrapper) return
    let timer: number | undefined
    const isStillLoading = () =>
      Boolean(wrapper.querySelector('[aria-busy="true"]'))
    const evaluate = () => {
      if (isStillLoading()) {
        window.clearTimeout(timer)
        timer = undefined
        setIsViewerReady(false)
        return
      }
      // One short wait, not restarted by the page's own redraws, so a viewer
      // that keeps changing while it draws cannot hold the scanner back.
      if (timer !== undefined) return
      timer = window.setTimeout(() => {
        timer = undefined
        if (!isStillLoading()) setIsViewerReady(true)
      }, 150)
    }
    evaluate()
    const observer = new MutationObserver(evaluate)
    observer.observe(wrapper, {
      attributeFilter: ['aria-busy'],
      attributes: true,
      childList: true,
      subtree: true,
    })
    return () => {
      observer.disconnect()
      window.clearTimeout(timer)
    }
  }, [previewUrl, isViewerLoading])

  // Measure the actual PDF page element bounds so scanner line is confined to it
  useEffect(() => {
    if (!pdfViewerWrapperRef.current || !isScanning || !isViewerReady) return
    const wrapper = pdfViewerWrapperRef.current
    const measure = () => {
      const page =
        wrapper.querySelector('.rpv-core__page-layer') ||
        wrapper.querySelector('[class*="page-layer"]') ||
        wrapper.querySelector('canvas')
      if (page && wrapper) {
        const wRect = wrapper.getBoundingClientRect()
        const pRect = page.getBoundingClientRect()
        const newLeft = Math.max(0, pRect.left - wRect.left)
        const newRight = Math.max(0, wRect.right - pRect.right)
        setScannerBounds((prev) =>
          prev.left === newLeft && prev.right === newRight
            ? prev
            : { left: newLeft, right: newRight },
        )
      }
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(wrapper)
    const mutationObserver = new MutationObserver(measure)
    mutationObserver.observe(wrapper, { childList: true, subtree: true })
    return () => {
      observer.disconnect()
      mutationObserver.disconnect()
    }
  }, [isScanning, isViewerReady, previewUrl])

  const toolbarPluginInstance = useMemo(
    () => ({
      install: (pluginFunctions: any) => {
        viewerRef.current = pluginFunctions
      },
      onViewerStateChange: (viewerState: any) => {
        if (viewerState && viewerState.scale) {
          setScale((prev) =>
            prev === viewerState.scale ? prev : viewerState.scale,
          )
        }
        return viewerState
      },
      onZoom: (e: any) => {
        setScale(e.scale)
      },
    }),
    [],
  )

  // Stays the same while the same request is open, so the preview is not
  // cleared and re-downloaded when the agent finishes and new data arrives.
  // A new AP upload starts as "job-<id>"; the real request carries the same
  // job id, so both count as the same request.
  const requestFileKey = useStableRequestKey([
    selectedItem?.processId,
    selectedItem?.id,
    selectedItem?.transactionId,
    selectedItem?.workflowInstanceId,
    selectedItem?.apAgentJobId ? `job-${selectedItem.apAgentJobId}` : undefined,
  ])

  const zoomTo = (nextScale: number) => {
    const boundedScale = Math.min(
      1.5,
      Math.max(0.75, Number(nextScale.toFixed(2))),
    )
    setScale(boundedScale)
    viewerRef.current?.zoom(boundedScale)
  }

  useEffect(() => {
    // Reset viewer state when request changes
    setSelectedFile(null)
    setPreviewUrl(null)
    setFileType(null)
    setScale(1)
    setIsViewerLoading(false)
    setIsFileMissing(false)
    setActiveHighlightTerm(null)
    lastFetchedRef.current = null
    userPickedFileRef.current = false
    if (ownedBlobUrlRef.current) {
      URL.revokeObjectURL(ownedBlobUrlRef.current)
      ownedBlobUrlRef.current = null
    }
  }, [requestFileKey])

  useEffect(() => {
    if (attachmentData && attachmentData.length > 0 && !selectedFile) {
      setSelectedFile(attachmentData.at(-1))
    }
  }, [attachmentData, requestFileKey, selectedFile])

  useEffect(() => {
    const el = viewerContainerRef.current
    if (!el) return
    el.addEventListener('mouseup', handleMouseUp)
    return () => {
      el.removeEventListener('mouseup', handleMouseUp)
    }
  }, [handleMouseUp])

  const fetchFileBinaryData = async (
    repoId: string,
    itemId: string,
    tenantId: any,
    userId: any,
    selectedFileId: any,
  ) => {
    if (isUuid(repoId) && isUuid(itemId)) {
      return fetchV6Binary(repoId, itemId, {
        instanceId: resolvedInstanceId,
        workflowId: workflowId || selectedWorkflow?.id,
      })
    }
    return fetchLegacyBinary(repoId, itemId, tenantId, userId, selectedFileId)
  }

  useEffect(() => {
    const fetchFile = async () => {
      const localUrl =
        selectedFile?._localFileUrl ||
        selectedItem?._localFileUrl ||
        selectedFile?.localUrl ||
        selectedItem?.localUrl
      if (localUrl) {
        if (lastFetchedRef.current?.localUrl === localUrl) {
          return
        }
        lastFetchedRef.current = { itemId: '', localUrl, repoId: '' }
        setPreviewUrl(localUrl)
        // The uploaded file's own type and name. Assuming PDF would open an
        // uploaded email (.eml) in the PDF viewer first and switch to the
        // email viewer later - a second load.
        const localName = String(
          selectedFile?.fileName ||
            selectedFile?.name ||
            selectedItem?._localFileName ||
            '',
        )
        setFileType(
          selectedFile?.type ||
            selectedItem?.type ||
            selectedItem?._localFileType ||
            (/\.eml$/i.test(localName) ? 'message/rfc822' : 'application/pdf'),
        )
        setIsViewerLoading(false)
        return
      }

      const repoId = String(
        selectedFile?.repositoryId ||
          selectedItem?.repositoryId ||
          repositoryId ||
          '',
      ).trim()
      const itemId = String(
        selectedFile?.itemId || selectedFile?.id || selectedItem?.itemId || '',
      ).trim()

      if (
        !repoId ||
        !itemId ||
        repoId === 'undefined' ||
        itemId === 'undefined'
      ) {
        if (selectedFile) setIsFileMissing(true)
        return
      }

      if (
        lastFetchedRef.current?.repoId === repoId &&
        lastFetchedRef.current?.itemId === itemId
      ) {
        return
      }

      // The uploaded file is already on screen and the server copy of the
      // same request has just arrived: keep showing what is there instead of
      // downloading it again and rebuilding the viewer.
      if (lastFetchedRef.current?.localUrl && !userPickedFileRef.current) {
        lastFetchedRef.current = {
          itemId,
          localUrl: lastFetchedRef.current.localUrl,
          repoId,
        }
        return
      }
      lastFetchedRef.current = { itemId, repoId }

      setIsViewerLoading(true)
      setIsFileMissing(false)
      try {
        const res = await fetchFileBinaryData(
          repoId,
          itemId,
          tenantId,
          userId,
          selectedFile?.id,
        )
        // Only the chosen file's download settles it: an earlier try from the list row may find nothing.
        if (!res) {
          lastFetchedRef.current = null
          if (selectedFile) setIsFileMissing(true)
        }
        if (res) {
          const previousBlobUrl = ownedBlobUrlRef.current
          ownedBlobUrlRef.current = res.isBlob ? res.url : null
          setPreviewUrl(res.url)
          setFileType(res.mimeType)
          // Release the old address after the viewer has switched away.
          if (previousBlobUrl && previousBlobUrl !== res.url) {
            window.setTimeout(() => URL.revokeObjectURL(previousBlobUrl), 1000)
          }
        }
      } catch (error) {
        console.error('Error fetching file:', error)
        lastFetchedRef.current = null
        if (selectedFile) setIsFileMissing(true)
      } finally {
        setIsViewerLoading(false)
      }
    }
    fetchFile()
  }, [selectedFile, repositoryId, selectedItem, tenantId, userId, previewRetry])

  // A request opened while the agent is still working may not have its file
  // stored yet: ask again every few seconds instead of leaving it empty.
  useEffect(() => {
    setPreviewRetry(0)
  }, [requestFileKey])

  useEffect(() => {
    if (previewUrl || isViewerLoading || !attachmentsFetched) return
    if (!isFileMissing && attachmentData?.length) return
    if (previewRetry >= (isCurrentlyProcessing ? 30 : 3)) return
    const timer = window.setTimeout(() => {
      lastFetchedRef.current = null
      void refetchAttachments()
      setPreviewRetry((count) => count + 1)
    }, 4000)
    return () => window.clearTimeout(timer)
  }, [
    previewUrl,
    isViewerLoading,
    attachmentsFetched,
    attachmentData,
    isFileMissing,
    isCurrentlyProcessing,
    previewRetry,
    refetchAttachments,
  ])

  const handleFieldChange = (key: string, value: string) => {
    setFormModel?.((prev: any) => {
      const next = { ...prev }
      updateValueInStructure(next, key, value)
      return next
    })
  }

  const getFieldType = (label: string) => {
    const l = label.toLowerCase()
    if (l.includes('date')) return 'date'
    if (l.includes('currency') || l.includes('status')) return 'dropdown'
    return 'text'
  }

  const getOptions = (label: string) => {
    const l = label.toLowerCase()
    if (l.includes('currency'))
      return [
        { id: 'USD', name: 'USD' },
        { id: 'EUR', name: 'EUR' },
        { id: 'GBP', name: 'GBP' },
        { id: 'INR', name: 'INR' },
        { id: 'AED', name: 'AED' },
      ]
    return []
  }

  const getFieldIcon = (label: string) => {
    const l = label.toLowerCase()
    if (l.includes('supplier') || l.includes('vendor')) return Store
    if (l.includes('invoice') || l.includes('number')) return ListFilter
    if (l.includes('date')) return HistoryIcon
    if (l.includes('total') || l.includes('amount') || l.includes('value'))
      return Wallet
    if (l.includes('currency')) return CreditCard
    return FileText
  }

  const previewFileName =
    selectedFile?.fileName ||
    selectedFile?.name ||
    selectedItem?.repositoryItem?.fileName ||
    selectedItem?.name ||
    selectedItem?._localFileName ||
    'document.pdf'

  // One duplicate decision for the card, the detail view and the header: any
  // of the duplicate flags or the duplicate check result counts.
  const isDuplicateText = (value: unknown) =>
    ['DETECTED', 'DUPLICATE', 'DUPLICATED'].includes(
      String(value ?? '')
        .trim()
        .toUpperCase(),
    )
  const duplicateCheck =
    resolvedAgentData?.duplicate_check ?? agentData?.duplicate_check
  const isDuplicateInvoice =
    Boolean(selectedItem?.isDuplicateInvoice) ||
    Boolean(selectedItem?.is_duplicate_invoice) ||
    Boolean(resolvedAgentData?.is_duplicate_invoice) ||
    Boolean(resolvedAgentData?.isDuplicateInvoice) ||
    Boolean(agentData?.is_duplicate_invoice) ||
    Boolean(agentData?.isDuplicateInvoice) ||
    isDuplicateText(duplicateCheck?.status) ||
    isDuplicateText(resolvedAgentData?.invoice_errors?.severity)
  const duplicateStatusLabel = isDuplicateInvoice
    ? 'Duplicate'
    : duplicateCheck?.status || 'No Duplicate'
  // A duplicate or a Non-Invoice document is not verified or posted: the
  // Supplier Verification card stays plain, with no pulse and no Verify button.
  const isNonInvoice = isNonInvoiceDecision(
    resolvedAgentData?.decision ||
      agentData?.decision ||
      selectedItem?.decision,
  )
  const skipSupplierVerification = isDuplicateInvoice || isNonInvoice
  // The agent's own vendor-master check (EZOFIS table or QuickBooks) fills the card; Verify stays for tickets it did not check.
  const supplierCard = supplierCardStatus(
    resolvedAgentData?.supplier_validation,
    supplierCheckState.status,
  )

  let previewContent = null
  if (previewUrl) {
    const isPdfPreview =
      fileType === 'application/pdf' ||
      String(previewFileName).toLowerCase().endsWith('.pdf')
    const isImagePreview =
      Boolean(fileType?.startsWith('image/')) ||
      /\.(png|jpe?g|gif|webp|bmp)$/i.test(String(previewFileName))

    previewContent = (
      <div
        className='relative h-full w-full overflow-hidden'
        ref={pdfViewerWrapperRef}
      >
        <DocumentPreviewViewer
          activeHighlightColor='var(--primary-9)'
          activeHighlightTerm={activeHighlightTerm}
          enableHighlight={Boolean(activeHighlightTerm)}
          fileName={previewFileName}
          fileUrl={previewUrl}
          focusRequestId={focusRequestId}
          highlightColors={activeHighlightColors}
          highlightTerms={activeHighlightTerm ? [activeHighlightTerm] : []}
          isImage={isImagePreview}
          isLoading={isViewerLoading}
          isPdf={isPdfPreview}
          key={`${requestFileKey}-${previewUrl}`}
        />
        {isScanning && isViewerReady && (
          <div className='pointer-events-none absolute inset-0 z-10 overflow-hidden'>
            <div
              className='bg-[color-mix(in srgb,var(--primary-9)_3%,transparent)] absolute inset-y-0'
              style={{
                left: scannerBounds.left,
                right: scannerBounds.right,
              }}
            />
            <div
              className='animate-scan absolute h-[1px] bg-[var(--primary-8)] shadow-[0_0_6px_var(--primary-9)]'
              style={{
                animationDuration: '8s',
                left: scannerBounds.left,
                right: scannerBounds.right,
              }}
            />
          </div>
        )}
      </div>
    )
  } else if (
    isPreviewPending({
      attachmentCount: attachmentData.length,
      attachmentsFetched,
      fileLoading: isViewerLoading,
      fileMissing: isFileMissing,
      requestLoading: Boolean(isCurrentlyProcessing),
    })
  ) {
    // The one loading indicator while the file is being fetched; the viewer
    // shows the same skeleton while it draws the document.
    previewContent = <SkeletonDocumentPreview flush />
  } else {
    previewContent = (
      <div className='flex h-full flex-col items-center justify-center p-6 text-center'>
        <Icon
          className='mb-4 size-12 text-[var(--gray-4)]'
          name='tabler:file-off'
        />
        <p className='text-[15px] font-semibold text-[var(--gray-11)]'>
          No document preview available
        </p>
      </div>
    )
  }

  return (
    <div className='relative flex h-full min-h-0 w-full flex-1 flex-col overflow-hidden font-sans'>
      <PhonePaneTabs value={phonePane} onChange={setPhonePane} />
      <div
        className='flex min-h-0 flex-1 overflow-hidden max-md:flex-col'
        ref={splitRowRef}
      >
        {/* Left Side - Document Viewer (width set by the slider) */}
        <div
          aria-hidden={viewerHidden}
          ref={viewerContainerRef}
          style={{ width: `${100 - rightPct}%` }}
          className={cn(
            'relative flex shrink-0 flex-col overflow-hidden',
            viewerHidden && 'invisible',
            'max-md:visible max-md:min-h-0 max-md:!w-full max-md:flex-1',
            phonePane !== 'document' && 'max-md:hidden',
          )}
        >
          {previewContent}

          {menuPosition && selectedText && (
            <menu
              className='animate-in fade-in slide-in-from-top-1 absolute z-50 flex max-h-60 w-56 flex-col rounded-lg border border-[var(--gray-3)] bg-surface py-1 shadow-lg duration-200'
              ref={dropdownRef}
              style={{
                left: `${menuPosition.x}px`,
                top: `${menuPosition.y}px`,
              }}
              onMouseDown={(e) => e.stopPropagation()}
              onMouseUp={(e) => e.stopPropagation()}
            >
              {/* Assign Header */}
              <div className='border-b border-[var(--gray-3)] bg-[var(--gray-1)]/50 px-3 py-1.5 text-[10px] font-semibold text-[var(--gray-11)]'>
                {'Assign "'}
                <span className='inline-block max-w-[140px] truncate align-bottom font-bold text-[var(--gray-13)]'>
                  {selectedText}
                </span>
                {'" to:'}
              </div>

              {/* Search Filter Input */}
              <div className='border-b border-[var(--gray-3)] px-2 py-1.5'>
                <input
                  className='w-full rounded border border-[var(--gray-3)] bg-transparent px-2 py-1 text-xs text-[var(--gray-13)] placeholder:font-normal focus:border-[var(--primary-3)] focus:outline-none'
                  placeholder='Filter fields...'
                  type='text'
                  value={searchFilter}
                  onChange={(e) => setSearchFilter(e.target.value)}
                  onClick={(e) => e.stopPropagation()}
                />
              </div>

              {/* Fields List */}
              <div className='max-h-40 min-h-[40px] flex-1 overflow-y-auto px-1 py-1'>
                {eligibleFields
                  .filter((key) =>
                    key.toLowerCase().includes(searchFilter.toLowerCase()),
                  )
                  .map((key) => (
                    <button
                      className='w-full rounded px-2.5 py-1.5 text-left text-xs font-semibold text-[var(--gray-12)] transition-colors hover:bg-[var(--primary-3)] hover:text-[var(--primary-9)] active:scale-95'
                      key={key}
                      type='button'
                      onClick={(e) => {
                        e.stopPropagation()
                        handleFieldSelect(key)
                      }}
                    >
                      {key}
                    </button>
                  ))}
                {eligibleFields.filter((key) =>
                  key.toLowerCase().includes(searchFilter.toLowerCase()),
                ).length === 0 && (
                  <div className='px-3 py-2 text-center text-xs font-medium text-[var(--gray-9)]'>
                    No matching fields
                  </div>
                )}
              </div>
            </menu>
          )}
        </div>

        <SplitResizeHandle
          containerRef={splitRowRef}
          rightPct={rightPct}
          onChange={setRightPct}
        />

        {/* Right Side - Analysis & Data (rest of the width) */}
        <div
          className={cn(
            // The divider's line is 10px before this column: pull back by that, so
            // the gap to the cards looks the same on both sides.
            'flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--gray-1)] md:-ml-2.5',
            phonePane !== 'details' && 'max-md:hidden',
          )}
        >
          <div className='flex min-h-0 flex-1 flex-col overflow-hidden'>
            {!selectedItem || Object.keys(selectedItem).length === 0 ? (
              <SummarySkeleton />
            ) : (
              <div className='flex h-full flex-col overflow-hidden'>
                <div className='shrink-0 space-y-4 p-4'>
                  {/* Sandbox accounts: the AP agent added this invoice's PO to the PO master (po_auto_master). */}
                  {typeof resolvedAgentData?.po_master_notice === 'string' &&
                    resolvedAgentData.po_master_notice.trim() && (
                      <div
                        className='flex items-start gap-3 rounded-xl border border-[var(--purple-3)] bg-[var(--purple-1)] p-3 text-xs text-[var(--purple-12)] shadow-xs'
                        role='status'
                      >
                        <AiBrandIcon
                          className='mt-0.5 size-4 shrink-0 text-[var(--purple-9)]'
                          variant='outline-purple'
                        />
                        <div className='space-y-0.5'>
                          <div className='font-semibold'>
                            {t`Purchase order added`}
                          </div>
                          <p className='leading-relaxed text-[var(--purple-11)]'>
                            {resolvedAgentData.po_master_notice}
                          </p>
                        </div>
                      </div>
                    )}
                  <div
                    className={cn(
                      'grid gap-3',
                      analysisCardCount <= 3 && 'grid-cols-1 sm:grid-cols-3',
                      analysisCardCount === 4 &&
                        'grid-cols-2 md:grid-cols-2 xl:grid-cols-4',
                      analysisCardCount === 5 &&
                        'grid-cols-2 lg:grid-cols-3 xl:grid-cols-5',
                      analysisCardCount >= 6 &&
                        'grid-cols-2 lg:grid-cols-3 xl:grid-cols-6',
                    )}
                  >
                    {(() => {
                      const poVal =
                        formModel?.['PO Number'] ||
                        formModel?.['PO No'] ||
                        formModel?.['po_number'] ||
                        formModel?.['poNumber'] ||
                        formModel?.['po_no'] ||
                        formModel?.['pono'] ||
                        formModel?.['Purchase Order'] ||
                        formModel?.['RXwLGHILLrreMmRqlk9mj'] ||
                        resolvedAgentData?.po_row?.['PO Number'] ||
                        resolvedAgentData?.['Extracted Invoice JSON']
                          ?.invoice_header?.['PO Number']

                      const hasPoMatchingData =
                        Boolean(resolvedAgentData?.decision) ||
                        Boolean(resolvedAgentData?.po_row) ||
                        Boolean(poVal && poVal !== '-' && poVal !== 'N/A')

                      const isPoMatchingLoading =
                        isCurrentlyProcessing || !hasPoMatchingData

                      // A duplicate invoice's decision says nothing about the PO:
                      // its PO Matching is judged on the PO itself (found, and
                      // the amounts agree), not on the "Duplicate" decision.
                      const duplicatePoMatch = getDuplicatePoMatch({
                        invoiceAmount: invoiceSummary?.amount,
                        poRow: resolvedAgentData?.po_row,
                      })
                      const isMatched = isDuplicateInvoice
                        ? duplicatePoMatch !== 'not_matched'
                        : resolvedAgentData?.decision === 'Matched' ||
                          (poVal && poVal !== '-' && poVal !== 'N/A')

                      return (
                        <AnalysisCard
                          align='left'
                          icon={Paperclip}
                          isLoading={isPoMatchingLoading}
                          isSelected={activeDetailView === 'po_matching'}
                          title={t`PO Matching`}
                          status={
                            isNonInvoice
                              ? t`Not Applicable`
                              : isDuplicateInvoice
                                ? duplicatePoMatch === 'matched'
                                  ? t`Matched`
                                  : duplicatePoMatch === 'partial'
                                    ? t`Partially Matched`
                                    : t`Not Matched`
                                : isMatched
                                  ? resolvedAgentData?.decision || t`Matched`
                                  : t`Not Matched`
                          }
                          // Non-Invoice: nothing was matched, so grey, not green.
                          statusType={
                            isNonInvoice
                              ? 'neutral'
                              : isDuplicateInvoice
                                ? duplicatePoMatch === 'matched'
                                  ? 'success'
                                  : duplicatePoMatch === 'partial'
                                    ? 'warning'
                                    : 'danger'
                                : getPoMatchingTone(
                                    resolvedAgentData?.decision ||
                                      selectedItem?.decision,
                                    Boolean(isMatched),
                                  )
                          }
                          subtitle={
                            isNonInvoice
                              ? t`Not an invoice`
                              : poVal &&
                                  poVal !== '-' &&
                                  poVal !== 'N/A' &&
                                  resolvedAgentData?.source_type
                                ? `via ${formatErpSystem(resolvedAgentData.source_type)}`
                                : undefined
                          }
                          value={
                            poVal && poVal !== '-' && poVal !== 'N/A'
                              ? `${poVal}`
                              : t`No PO Found`
                          }
                          onClick={() => setActiveDetailView('po_matching')}
                        />
                      )
                    })()}
                    {(() => {
                      const hasDupData =
                        Boolean(resolvedAgentData?.duplicate_check) ||
                        Boolean(agentData?.duplicate_check) ||
                        Boolean(resolvedAgentData?.invoice_errors)

                      // A Non-Invoice is never checked for duplicates, so it has
                      // no duplicate data to wait for.
                      const isDupLoading =
                        isCurrentlyProcessing || (!hasDupData && !isNonInvoice)

                      return (
                        <AnalysisCard
                          align='left'
                          icon={Layers}
                          isLoading={isDupLoading}
                          isPulsing={isDuplicateInvoice && !isDupLoading}
                          isSelected={activeDetailView === 'duplicate_check'}
                          title={t`Duplicate Detection`}
                          status={
                            isNonInvoice && !isDuplicateInvoice
                              ? t`Not Applicable`
                              : localizeRequestStatus(
                                  i18n,
                                  duplicateStatusLabel,
                                )
                          }
                          statusType={
                            isDuplicateInvoice
                              ? 'danger'
                              : isNonInvoice
                                ? 'neutral'
                                : 'success'
                          }
                          value={
                            isNonInvoice && !isDuplicateInvoice
                              ? t`Not an invoice`
                              : duplicateCheck?.message ||
                                (isDuplicateInvoice
                                  ? t`Duplicate invoice detected`
                                  : t`No duplicates detected`)
                          }
                          onClick={() => setActiveDetailView('duplicate_check')}
                        />
                      )
                    })()}
                    {supplierCard === 'not_run' && (
                      <AnalysisCard
                        align='left'
                        icon={Wand2}
                        isLoading={false}
                        isPulsing={!skipSupplierVerification}
                        title={t`Supplier Verification`}
                        value={t`Not Verified`}
                        isSelected={
                          activeDetailView === 'supplier_verification'
                        }
                        statusContent={
                          viewOnly || skipSupplierVerification ? undefined : (
                            <button
                              className='relative inline-flex shrink-0 animate-pulse items-center gap-1.5 rounded-lg border border-[var(--primary-4)] bg-[var(--primary-2)] px-2.5 py-1 text-[10px] font-bold text-[var(--primary-9)] shadow-sm transition-all hover:scale-[1.02] hover:animate-none hover:bg-[var(--primary-3)] hover:text-[var(--primary-10)] active:scale-95'
                              title={t`Validate supplier credentials and ensure vendor compliance`}
                              type='button'
                              onClick={(e) => {
                                e.stopPropagation() // don't also fire the card's onClick
                                handleVerifySupplierClick()
                              }}
                            >
                              <Icon className='size-3.5' name='lucide:bot' />
                              {t`Verify`}
                            </button>
                          )
                        }
                        statusType={
                          skipSupplierVerification ? 'info' : 'warning'
                        }
                        onClick={() => {
                          if (viewOnly || skipSupplierVerification) return
                          showToast({
                            message: t`Please click 'Verify' to validate this supplier and ensure vendor compliance.`,
                          })
                        }}
                      />
                    )}
                    {supplierCard === 'pending' && (
                      <AnalysisCard
                        align='left'
                        icon={Wand2}
                        isLoading={false}
                        status={t`Verifying...`}
                        statusType='info'
                        title={t`Supplier Verification`}
                        isSelected={
                          activeDetailView === 'supplier_verification'
                        }
                        value={
                          <span className='inline-flex animate-pulse items-center gap-1.5 text-xs font-medium text-[var(--gray-10)]'>
                            <Icon
                              className='h-3.5 w-3.5 animate-spin text-[var(--primary-9)]'
                              name='tabler:loader-2'
                            />
                            {t`Verifying...`}
                          </span>
                        }
                      />
                    )}
                    {supplierCard === 'complete' && (
                      <AnalysisCard
                        align='left'
                        icon={Store}
                        title={t`Supplier Verification`}
                        isLoading={
                          isCurrentlyProcessing ||
                          (!resolvedAgentData?.supplier_validation &&
                            !supplierCheckState.data)
                        }
                        isSelected={
                          activeDetailView === 'supplier_verification'
                        }
                        status={localizeRequestStatus(
                          i18n,
                          resolvedAgentData?.supplier_validation?.status ||
                            supplierCheckState.data?.status ||
                            'Verified',
                        )}
                        statusType={
                          resolvedAgentData?.supplier_validation?.status ===
                            'ACTIVE' ||
                          supplierCheckState.data?.statusType === 'success'
                            ? 'success'
                            : 'warning'
                        }
                        value={
                          resolvedAgentData?.supplier_validation
                            ?.validation_details?.reason ||
                          supplierCheckState.data?.value ||
                          t`Supplier verified`
                        }
                        onClick={() =>
                          setActiveDetailView('supplier_verification')
                        }
                      />
                    )}
                    {receiptMatching && (
                      <AnalysisCard
                        align='right'
                        icon={PackageCheck}
                        isLoading={isCurrentlyProcessing}
                        isSelected={activeDetailView === 'receipt_matching'}
                        status={receiptLabel(receiptMatching.status)}
                        statusType={receiptTone(receiptMatching.status)}
                        title={t`Goods Receipt Matching`}
                        value={receiptMatching.reason}
                        onClick={() => setActiveDetailView('receipt_matching')}
                      />
                    )}
                    {showGlValidation && glValidationDisplay && (
                      <AnalysisCard
                        align='right'
                        icon={ListFilter}
                        isSelected={activeDetailView === 'gl_matching'}
                        statusType={glValidationDisplay.statusType}
                        title={t`GL Account Matching`}
                        isLoading={
                          isCurrentlyProcessing ||
                          (!hasGlValidationData(resolvedAgentData) &&
                            !hasGlValidationData(agentData) &&
                            (!glValidationDisplay?.account ||
                              glValidationDisplay.account === 'Not Available'))
                        }
                        status={localizeRequestStatus(
                          i18n,
                          glValidationDisplay.status,
                        )}
                        value={
                          glValidationDisplay.account ||
                          glValidationDisplay.status
                        }
                        onClick={() => setActiveDetailView('gl_matching')}
                      />
                    )}
                    {showBackOrder &&
                    backOrderDisplay?.status === 'Detected' ? (
                      <AnalysisCard
                        align='right'
                        icon={PackageX}
                        isSelected={activeDetailView === 'back_order'}
                        statusType={backOrderDisplay.statusType}
                        title={t`Back Order`}
                        value={backOrderDisplay.value}
                        isLoading={
                          isCurrentlyProcessing ||
                          (!hasBackOrderData(resolvedAgentData) &&
                            !hasBackOrderData(agentData) &&
                            (!backOrderDisplay?.value ||
                              backOrderDisplay.value === '---'))
                        }
                        status={localizeRequestStatus(
                          i18n,
                          backOrderDisplay.status,
                        )}
                        onClick={() => {
                          setActiveDetailView('back_order')
                          setActiveBackOrderTab('current')
                        }}
                      />
                    ) : isRequestCompleted ? (
                      <AnalysisCard
                        align='right'
                        icon={CreditCard}
                        isSelected={activeDetailView === 'payment_terms'}
                        statusType='success'
                        value={completionCard.value}
                        statusContent={
                          completionCard.badge ? (
                            <div className='flex items-center gap-1 rounded-full border border-[var(--purple-3)] bg-[var(--purple-1)] px-2 py-0.5 text-[9px] font-semibold text-[var(--purple-9)]'>
                              <span>{completionCard.badge}</span>
                              <span className='size-1.5 rounded-full bg-[var(--purple-9)]' />
                            </div>
                          ) : undefined
                        }
                        subtitle={
                          agentData?.paymentSyncSubtitle ||
                          [
                            completionCard.system
                              ? `via ${formatErpSystem(completionCard.system)}`
                              : '',
                            formattedPaymentSyncTime,
                          ]
                            .filter(Boolean)
                            .join(' · ') ||
                          undefined
                        }
                        title={
                          completionCard.kind === 'payment'
                            ? t`Payment Status`
                            : t`Completion Status`
                        }
                        onClick={() => setActiveDetailView('payment_terms')}
                      />
                    ) : (
                      <AnalysisCard
                        align='right'
                        icon={Calendar}
                        isSelected={activeDetailView === 'payment_terms'}
                        statusType={paymentTermsDisplay.statusType}
                        title={t`Payment Terms`}
                        isLoading={
                          isCurrentlyProcessing ||
                          (!resolvedAgentData?.payment_terms &&
                            !agentData?.payment_terms &&
                            (!paymentTermsDisplay?.termsDisplay ||
                              paymentTermsDisplay.termsDisplay === '-'))
                        }
                        status={
                          paymentTermsDisplay.calculationText ||
                          resolvedAgentData?.payment_terms?.raw ||
                          'In due'
                        }
                        value={
                          paymentTermsDisplay.daysText
                            ? paymentTermsDisplay.daysText.replace(
                                /days/i,
                                'Days',
                              )
                            : '0 Days'
                        }
                        onClick={() => setActiveDetailView('payment_terms')}
                      />
                    )}
                    {showMatterValidation && matterValidationDisplay && (
                      <AnalysisCard
                        align='right'
                        icon={Briefcase}
                        isSelected={activeDetailView === 'matter_validation'}
                        statusType={matterValidationDisplay.statusType}
                        title={t`Matter Validation`}
                        value={matterValidationDisplay.value}
                        isLoading={
                          isCurrentlyProcessing &&
                          (!matterValidationDisplay?.value ||
                            matterValidationDisplay.value === '---')
                        }
                        status={localizeRequestStatus(
                          i18n,
                          matterLabel(agentData?.matter_validation?.status),
                        )}
                        onClick={() => setActiveDetailView('matter_validation')}
                      />
                    )}
                  </div>
                  {apAgentBlock && resolvedInstanceId && (
                    <ApAgentRunRow
                      activityId={apAgentBlock.id}
                      attachments={selectedItem?.attachments || []}
                      instanceId={resolvedInstanceId}
                      key={resolvedInstanceId}
                      processing={Boolean(isCurrentlyProcessing)}
                      viewOnly={viewOnly}
                      workflowId={workflowId || selectedWorkflow?.id}
                      nodeIsCurrent={
                        String(selectedItem?.activityId || '') ===
                        apAgentBlock.id
                      }
                      nodeName={
                        apAgentBlock.settings?.label || t`AP Invoice agent`
                      }
                    />
                  )}
                </div>

                {!activeDetailView && (
                  <div className='no-scrollbar @container sticky top-0 z-10 shrink-0 scrollbar-none overflow-x-auto border-b border-[var(--gray-3)] bg-surface px-4 pt-2'>
                    <div className='flex items-center justify-between gap-4'>
                      <div className='flex min-w-0 flex-nowrap items-center gap-x-3 @xl:gap-x-6 @3xl:gap-x-8'>
                        {[
                          {
                            icon: FileText,
                            id: 'summary',
                            label: t`Extracted Data`,
                          },
                          {
                            icon: Layers,
                            id: 'line_items',
                            label: t`Line Items`,
                          },
                          {
                            icon: Paperclip,
                            id: 'attachments',
                            label: t`Attachments`,
                          },
                          {
                            icon: MessageCircle,
                            id: 'comments',
                            label: t`Comments`,
                          },
                          {
                            icon: HistoryIcon,
                            id: 'history',
                            label: t`History`,
                          },
                        ].map((tab) => (
                          <button
                            key={tab.id}
                            className={cn(
                              '-mb-[2px] flex shrink-0 items-center gap-1.5 border-b-2 pb-3.5 text-[11px] font-semibold whitespace-nowrap transition-all sm:gap-2',
                              activeTab === tab.id
                                ? 'border-[var(--primary-9)] text-[var(--primary-9)]'
                                : 'border-transparent text-[var(--gray-11)] hover:text-[var(--gray-13)]',
                            )}
                            onClick={() => setActiveTab(tab.id)}
                          >
                            <tab.icon className='hidden h-4 w-4 shrink-0 @min-[30rem]:block' />
                            <span>{tab.label}</span>
                            {tab.id === 'attachments' &&
                              attachmentData?.length > 0 && (
                                <span className='rounded bg-[var(--gray-2)] px-1.5 py-0.5 text-[10px] text-[var(--gray-11)]'>
                                  {attachmentData.length}
                                </span>
                              )}

                            {tab.id === 'comments' &&
                              commentsData &&
                              commentsData.length > 0 && (
                                <span className='rounded bg-[var(--gray-2)] px-1.5 py-0.5 text-[10px] text-[var(--gray-11)]'>
                                  {commentsData.length}
                                </span>
                              )}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                )}

                <div className='flex min-h-0 flex-1 flex-col'>
                  {activeDetailView ? (
                    <>
                      {activeDetailView === 'po_matching' && (
                        <DetailReportView
                          icon={Paperclip}
                          title={t`PO Matching Analysis`}
                          status={
                            resolvedAgentData?.decision ||
                            (poVal && poVal !== '-' && poVal !== 'N/A'
                              ? t`Matched`
                              : t`Not Matched`)
                          }
                          statusType={
                            resolvedAgentData?.decision === 'Matched' ||
                            (poVal && poVal !== '-' && poVal !== 'N/A')
                              ? 'success'
                              : 'warning'
                          }
                          onClose={() => setActiveDetailView(null)}
                        >
                          <div className='space-y-4'>
                            {/* AI Insight & Match Score Overview Banner */}
                            {(resolvedAgentData?.ai_insight ||
                              resolvedAgentData?.reason ||
                              resolvedAgentData?.score !== undefined) && (
                              <div className='grid grid-cols-1 gap-3 md:grid-cols-3'>
                                {resolvedAgentData?.ai_insight && (
                                  <div className='flex items-start gap-3 rounded-xl border border-[var(--purple-3)] bg-[var(--purple-1)] p-3.5 text-xs text-[var(--purple-11)] shadow-xs md:col-span-2'>
                                    <AiBrandIcon
                                      className='mt-0.5 size-4.5 shrink-0 text-[var(--purple-9)]'
                                      variant='outline-purple'
                                    />
                                    <div className='space-y-1'>
                                      <div className='flex items-center gap-1.5 text-xs font-semibold text-[var(--purple-12)]'>
                                        {t`AI Insight & Verification Summary`}
                                      </div>
                                      <p className='leading-relaxed font-medium text-[var(--purple-12)]'>
                                        {resolvedAgentData.ai_insight}
                                      </p>
                                      {resolvedAgentData.reason && (
                                        <p className='border-t border-[var(--purple-3)]/60 pt-1 text-[11px] leading-relaxed text-[var(--purple-11)] opacity-90'>
                                          {resolvedAgentData.reason}
                                        </p>
                                      )}
                                    </div>
                                  </div>
                                )}

                                <div
                                  className={cn(
                                    'flex flex-col items-center justify-center rounded-xl border p-3.5 text-center shadow-xs',
                                    (resolvedAgentData?.score ?? 100) >= 90
                                      ? 'border-[var(--green-3)] bg-[var(--green-1)] text-[var(--green-11)]'
                                      : 'border-[var(--amber-3)] bg-[var(--amber-1)] text-[var(--amber-11)]',
                                  )}
                                >
                                  <span className='mb-0.5 text-[11px] font-medium text-[var(--gray-11)]'>
                                    {t`Match Score`}
                                  </span>
                                  <div className='flex items-baseline gap-1'>
                                    <span className='text-2xl font-bold tracking-tight text-[var(--gray-13)]'>
                                      {resolvedAgentData?.score !== undefined
                                        ? `${resolvedAgentData.score}%`
                                        : '100%'}
                                    </span>
                                    <span className='text-xs font-semibold text-[var(--green-9)]'>
                                      {resolvedAgentData?.decision || 'Matched'}
                                    </span>
                                  </div>
                                  {resolvedAgentData?.source_type && (
                                    <span className='mt-0.5 text-[10px] text-[var(--gray-10)]'>
                                      {resolvedAgentData.source_type}
                                    </span>
                                  )}
                                </div>
                              </div>
                            )}

                            {/* Document & Procurement Ledger Mapping */}
                            {(() => {
                              const poRowObj =
                                getPoRowObj(
                                  resolvedAgentData,
                                  selectedItem,
                                  matchingProc,
                                ) ||
                                resolvedAgentData?.po_row ||
                                agentData?.po_row

                              const poLineItemsMapped =
                                poRowObj?.['PO Line Item Mapped'] ||
                                poRowObj?.po_line_item_mapped ||
                                poRowObj?.line_items ||
                                []

                              const supplierIdVal =
                                poRowObj?.['Supplier Id'] ||
                                poRowObj?.['Supplier ID'] ||
                                poRowObj?.['Supplier_Id'] ||
                                poRowObj?.supplier_id ||
                                poRowObj?.['Vendor Id']

                              const poDateVal =
                                poRowObj?.['PO Date'] ||
                                poRowObj?.['po_date'] ||
                                poRowObj?.poDate

                              const currencyVal =
                                poRowObj?.['Currency'] ||
                                poRowObj?.currency ||
                                'USD'

                              const poAmountVal =
                                poRowObj?.['PO Amount'] !== undefined &&
                                poRowObj?.['PO Amount'] !== null
                                  ? poRowObj['PO Amount']
                                  : poRowObj?.total !== undefined &&
                                      poRowObj?.total !== null
                                    ? poRowObj.total
                                    : poRowObj?.po_amount

                              const sourceSystemVal =
                                formatErpSystem(
                                  poRowObj?.source ||
                                    poRowObj?.source_type ||
                                    resolvedAgentData?.source_type,
                                ) || 'SAP'

                              // Extract extra key-values from poRowObj that aren't part of standard display
                              const standardKeys = new Set([
                                'PO Number',
                                'po_number',
                                'PO No',
                                'po_no',
                                'Supplier',
                                'supplier',
                                'Supplier Name',
                                'Supplier Id',
                                'Supplier ID',
                                'Supplier_Id',
                                'supplier_id',
                                'Vendor Id',
                                'Vendor',
                                'PO Date',
                                'po_date',
                                'poDate',
                                'PO Amount',
                                'po_amount',
                                'Currency',
                                'currency',
                                'source',
                                'source_type',
                                'sourceType',
                                'total',
                                'matches',
                                'PO Line Item Mapped',
                                'po_line_item_mapped',
                                'line_items',
                              ])

                              const extraPoRowEntries =
                                poRowObj && typeof poRowObj === 'object'
                                  ? Object.entries(poRowObj).filter(
                                      ([k, v]) =>
                                        !standardKeys.has(k) &&
                                        v !== null &&
                                        v !== undefined &&
                                        v !== '' &&
                                        typeof v !== 'object',
                                    )
                                  : []

                              return (
                                <>
                                  {/* Document & Procurement Ledger Mapping */}
                                  <div className='space-y-2.5'>
                                    <h4 className='text-xs font-semibold text-[var(--gray-12)]'>
                                      {t`Document & Procurement Ledger Mapping`}
                                    </h4>
                                    <div className='grid grid-cols-2 gap-2.5 rounded-xl border border-[var(--gray-2)] bg-[var(--gray-2)]/50 p-3 text-xs sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6'>
                                      {[
                                        {
                                          label: t`PO Number`,
                                          value:
                                            poVal ||
                                            poRowObj?.['PO Number'] ||
                                            poRowObj?.po_number ||
                                            'N/A',
                                        },
                                        {
                                          label: t`Source System`,
                                          value: sourceSystemVal || 'N/A',
                                        },
                                        {
                                          label: t`Vendor Name`,
                                          value:
                                            poRowObj?.['Supplier'] ||
                                            poRowObj?.supplier ||
                                            resolvedAgentData?.[
                                              'Extracted Invoice JSON'
                                            ]?.invoice_header?.[
                                              'Vendor Name'
                                            ] ||
                                            formModel?.['Supplier Name'] ||
                                            formModel?.['Vendor Name'] ||
                                            selectedItem?.vendorName ||
                                            'N/A',
                                        },
                                        {
                                          label: t`Supplier ID`,
                                          value: supplierIdVal || 'N/A',
                                        },
                                        {
                                          label: t`PO Date`,
                                          value: poDateVal || 'N/A',
                                        },
                                        {
                                          label: t`Authorized Amount`,
                                          value: poAmountVal
                                            ? `${currencyVal} ${poAmountVal}`
                                            : agentData?.po_matching
                                                ?.po_amount || 'N/A',
                                        },
                                        ...extraPoRowEntries.map(([k, v]) => ({
                                          label: String(k),
                                          value: String(v),
                                        })),
                                      ].map((item, idx) => {
                                        const isExpanded =
                                          !!expandedLedgerKeys[item.label]
                                        return (
                                          <div
                                            key={idx}
                                            className={cn(
                                              'group/card min-w-0 cursor-pointer space-y-0.5 rounded-lg border border-[var(--gray-3)]/60 bg-surface/80 p-2.5 shadow-2xs transition-all hover:border-[var(--primary-4)] hover:bg-surface hover:shadow-xs',
                                              isExpanded &&
                                                'col-span-2 border-[var(--primary-4)] bg-surface shadow-xs sm:col-span-2 md:col-span-3',
                                            )}
                                            onClick={() =>
                                              setExpandedLedgerKeys((prev) => ({
                                                ...prev,
                                                [item.label]: !prev[item.label],
                                              }))
                                            }
                                          >
                                            <span
                                              className={cn(
                                                'block w-full text-[11px] font-medium text-[var(--gray-10)] transition-all',
                                                isExpanded
                                                  ? 'break-words whitespace-normal'
                                                  : 'truncate group-hover/card:break-words group-hover/card:whitespace-normal',
                                              )}
                                            >
                                              {item.label}
                                            </span>
                                            <div
                                              className={cn(
                                                'block w-full text-xs font-semibold text-[var(--gray-13)] transition-all',
                                                isExpanded
                                                  ? 'break-words whitespace-normal'
                                                  : 'truncate group-hover/card:break-words group-hover/card:whitespace-normal',
                                              )}
                                            >
                                              {item.value}
                                            </div>
                                          </div>
                                        )
                                      })}
                                    </div>
                                  </div>

                                  {/* Mapped PO Line Items from ERP / po_row */}
                                  {Array.isArray(poLineItemsMapped) &&
                                    poLineItemsMapped.length > 0 && (
                                      <div className='space-y-2.5'>
                                        <div className='flex items-center justify-between'>
                                          <h4 className='flex items-center gap-1.5 text-xs font-semibold text-[var(--gray-12)]'>
                                            <span>{t`ERP PO Line Items Mapped`}</span>
                                          </h4>
                                          <span className='inline-flex items-center gap-1 rounded-md border border-[var(--primary-3)] bg-[var(--primary-1)] px-2 py-0.5 text-[10px] font-semibold text-[var(--primary-10)]'>
                                            <Icon
                                              className='h-3 w-3 shrink-0 text-[var(--primary-9)]'
                                              name='tabler:list-check'
                                            />
                                            <span>
                                              {poLineItemsMapped.length}{' '}
                                              {t`Line Items Mapped`}
                                            </span>
                                          </span>
                                        </div>
                                        <div className='overflow-x-auto rounded-xl border border-[var(--gray-2)] bg-surface'>
                                          <table className='w-full min-w-[700px] border-collapse text-left text-xs'>
                                            <thead>
                                              <tr className='border-b border-[var(--gray-2)] bg-[var(--gray-2)]/50 text-[11px] font-semibold text-[var(--gray-11)]'>
                                                <th className='w-12 px-3 py-2 text-center'>
                                                  #
                                                </th>
                                                <th className='px-3 py-2'>{t`Material ID`}</th>
                                                <th className='px-3 py-2'>{t`Description`}</th>
                                                <th className='px-3 py-2'>{t`Material Group`}</th>
                                                <th className='px-3 py-2 text-center'>{t`Plant`}</th>
                                                <th className='px-3 py-2 text-center'>{t`Category`}</th>
                                                <th className='px-3 py-2 text-center'>{t`Qty / UOM`}</th>
                                                <th className='px-3 py-2 text-right'>{t`Unit Cost`}</th>
                                                <th className='px-3 py-2 text-right'>{t`Net Value`}</th>
                                              </tr>
                                            </thead>
                                            <tbody className='divide-y divide-[var(--gray-2)]'>
                                              {poLineItemsMapped.map(
                                                (item: any, idx: number) => {
                                                  const lineNo =
                                                    item.Line ??
                                                    item['Item Number'] ??
                                                    item.item_no ??
                                                    idx + 1
                                                  const matId =
                                                    item['Material Id'] ||
                                                    item['Material ID'] ||
                                                    item.material_id ||
                                                    '-'
                                                  const matDesc =
                                                    item[
                                                      'Material Description'
                                                    ] ||
                                                    item.Description ||
                                                    item.description ||
                                                    '-'
                                                  const matGroup =
                                                    item['Material Group'] ||
                                                    item.material_group ||
                                                    '-'
                                                  const plant =
                                                    item.Plant ||
                                                    item.plant ||
                                                    '-'
                                                  const cat =
                                                    item['Item Category'] ||
                                                    item.item_category ||
                                                    'Standard'
                                                  const qty =
                                                    item.Quantity ??
                                                    item['Order Quantity'] ??
                                                    '-'
                                                  const uom =
                                                    item['Unit of Measure'] ||
                                                    item.uom ||
                                                    ''
                                                  const price =
                                                    item['Unit Cost'] ??
                                                    item['Net Price'] ??
                                                    '-'
                                                  const priceUnit =
                                                    item['Price Unit'] || '1'
                                                  const extended =
                                                    item.Extended ??
                                                    item['Net Value'] ??
                                                    item.amount ??
                                                    '-'

                                                  return (
                                                    <tr
                                                      className='transition-colors hover:bg-[var(--gray-1)]'
                                                      key={idx}
                                                    >
                                                      <td className='px-3 py-2 text-center font-mono text-[11px] text-[var(--gray-10)]'>
                                                        {lineNo}
                                                      </td>
                                                      <td className='px-3 py-2 font-mono text-xs font-semibold text-[var(--primary-9)]'>
                                                        <span className='block w-full max-w-[140px] truncate transition-all hover:break-words hover:whitespace-normal'>
                                                          {matId}
                                                        </span>
                                                      </td>
                                                      <td className='px-3 py-2 font-medium text-[var(--gray-13)]'>
                                                        <span className='block w-full max-w-[240px] truncate transition-all hover:break-words hover:whitespace-normal'>
                                                          {matDesc}
                                                        </span>
                                                      </td>
                                                      <td className='px-3 py-2 text-[11px] text-[var(--gray-11)]'>
                                                        <span className='block w-full max-w-[180px] truncate transition-all hover:break-words hover:whitespace-normal'>
                                                          {matGroup}
                                                        </span>
                                                      </td>
                                                      <td className='px-3 py-2 text-center font-mono text-[11px] text-[var(--gray-12)]'>
                                                        {plant}
                                                      </td>
                                                      <td className='px-3 py-2 text-center text-[11px] text-[var(--gray-11)]'>
                                                        {cat}
                                                      </td>
                                                      <td className='px-3 py-2 text-center font-medium text-[var(--gray-13)]'>
                                                        {qty} {uom}
                                                      </td>
                                                      <td className='px-3 py-2 text-right font-medium text-[var(--gray-12)]'>
                                                        {price !== '-'
                                                          ? `${currencyVal} ${price}`
                                                          : '-'}
                                                        {priceUnit &&
                                                          priceUnit !== '1' && (
                                                            <span className='block text-[10px] text-[var(--gray-10)]'>
                                                              /{priceUnit}
                                                            </span>
                                                          )}
                                                      </td>
                                                      <td className='px-3 py-2 text-right font-bold text-[var(--gray-13)]'>
                                                        {extended !== '-'
                                                          ? `${currencyVal} ${extended}`
                                                          : '-'}
                                                      </td>
                                                    </tr>
                                                  )
                                                },
                                              )}
                                            </tbody>
                                          </table>
                                        </div>
                                      </div>
                                    )}
                                </>
                              )
                            })()}

                            {/* Side-by-Side Field Matching Table */}
                            {Array.isArray(
                              resolvedAgentData?.debug?.[
                                'Side-by-side Field Matching'
                              ],
                            ) &&
                              resolvedAgentData.debug[
                                'Side-by-side Field Matching'
                              ].length > 0 && (
                                <div className='space-y-2.5'>
                                  <div className='flex items-center justify-between'>
                                    <h4 className='text-xs font-semibold text-[var(--gray-12)]'>
                                      {t`Field Matching`}
                                    </h4>
                                    <span className='inline-flex items-center gap-1 rounded-md border border-[var(--green-3)] bg-[var(--green-1)] px-2 py-0.5 text-[10px] font-semibold text-[var(--green-10)]'>
                                      <Icon
                                        className='h-3 w-3 shrink-0 text-[var(--green-9)]'
                                        name='tabler:circle-check'
                                      />
                                      <span>
                                        {
                                          resolvedAgentData.debug[
                                            'Side-by-side Field Matching'
                                          ].length
                                        }{' '}
                                        {t`Header Fields Checked`}
                                      </span>
                                    </span>
                                  </div>
                                  <div className='overflow-hidden rounded-xl border border-[var(--gray-2)] bg-surface'>
                                    <table className='w-full border-collapse text-left text-xs'>
                                      <thead>
                                        <tr className='border-b border-[var(--gray-2)] bg-[var(--gray-2)]/50 text-[11px] font-semibold text-[var(--gray-11)]'>
                                          <th className='px-3 py-2'>{t`Field`}</th>
                                          <th className='px-3 py-2'>{t`Invoice Value`}</th>
                                          <th className='px-3 py-2'>{t`PO Value`}</th>
                                          <th className='px-3 py-2 text-right'>{t`Score`}</th>
                                        </tr>
                                      </thead>
                                      <tbody className='divide-y divide-[var(--gray-2)]'>
                                        {resolvedAgentData.debug[
                                          'Side-by-side Field Matching'
                                        ].map((row: any, idx: number) => (
                                          <tr
                                            className='transition-colors hover:bg-[var(--gray-1)]'
                                            key={idx}
                                          >
                                            <td className='px-3 py-2 font-medium text-[var(--gray-13)]'>
                                              {row.Field}
                                            </td>
                                            <td className='px-3 py-2 text-[var(--gray-12)]'>
                                              {String(
                                                row['Invoice Value'] ?? '-',
                                              )}
                                            </td>
                                            <td className='px-3 py-2 text-[var(--gray-12)]'>
                                              {String(row['PO Value'] ?? '-')}
                                            </td>
                                            <td className='px-3 py-2 text-right'>
                                              <span
                                                className={cn(
                                                  'inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold',
                                                  Number(row.Score) >= 100
                                                    ? 'border border-[var(--green-3)] bg-[var(--green-2)] text-[var(--green-9)]'
                                                    : Number(row.Score) >= 80
                                                      ? 'border border-[var(--amber-3)] bg-[var(--amber-2)] text-[var(--amber-9)]'
                                                      : 'border border-[var(--red-3)] bg-[var(--red-2)] text-[var(--red-9)]',
                                                )}
                                              >
                                                {row.Score}%
                                              </span>
                                            </td>
                                          </tr>
                                        ))}
                                      </tbody>
                                    </table>
                                  </div>
                                </div>
                              )}

                            {/* Side-by-Side Line Item Matching Table */}
                            {Array.isArray(
                              resolvedAgentData?.debug?.[
                                'Side-by-side Line Item matching'
                              ],
                            ) &&
                              resolvedAgentData.debug[
                                'Side-by-side Line Item matching'
                              ].length > 0 && (
                                <div className='space-y-2.5'>
                                  <div className='flex items-center justify-between'>
                                    <h4 className='text-xs font-semibold text-[var(--gray-12)]'>
                                      {t`Line Item Matching`}
                                    </h4>
                                    <span className='inline-flex items-center gap-1 rounded-md border border-[var(--green-3)] bg-[var(--green-1)] px-2 py-0.5 text-[10px] font-semibold text-[var(--green-10)]'>
                                      <Icon
                                        className='h-3 w-3 shrink-0 text-[var(--green-9)]'
                                        name='tabler:circle-check'
                                      />
                                      <span>
                                        {
                                          resolvedAgentData.debug[
                                            'Side-by-side Line Item matching'
                                          ].length
                                        }{' '}
                                        {t`Line Items Verified`}
                                      </span>
                                    </span>
                                  </div>
                                  <div className='overflow-hidden rounded-xl border border-[var(--gray-2)] bg-surface'>
                                    <table className='w-full border-collapse text-left text-xs'>
                                      <thead>
                                        <tr className='border-b border-[var(--gray-2)] bg-[var(--gray-2)]/50 text-[11px] font-semibold text-[var(--gray-11)]'>
                                          <th className='px-3 py-2'>{t`Item Description`}</th>
                                          <th className='px-3 py-2 text-center'>{t`Quantity (Inv / PO)`}</th>
                                          <th className='px-3 py-2 text-right'>{t`Unit Price (Inv / PO)`}</th>
                                          <th className='px-3 py-2 text-right'>{t`Total Amount (Inv / PO)`}</th>
                                          <th className='px-3 py-2 text-right'>{t`Line Score`}</th>
                                        </tr>
                                      </thead>
                                      <tbody className='divide-y divide-[var(--gray-2)]'>
                                        {resolvedAgentData.debug[
                                          'Side-by-side Line Item matching'
                                        ].map((line: any, idx: number) => (
                                          <tr
                                            className='transition-colors hover:bg-[var(--gray-1)]'
                                            key={idx}
                                          >
                                            <td className='px-3 py-2 font-medium text-[var(--gray-13)]'>
                                              <div>
                                                {line.Description?.[
                                                  'Invoice Value'
                                                ] || 'N/A'}
                                              </div>
                                              {line.Description?.['PO Value'] &&
                                                line.Description?.[
                                                  'PO Value'
                                                ] !==
                                                  line.Description?.[
                                                    'Invoice Value'
                                                  ] && (
                                                  <div className='text-[10px] text-[var(--gray-10)]'>
                                                    PO:{' '}
                                                    {
                                                      line.Description[
                                                        'PO Value'
                                                      ]
                                                    }
                                                  </div>
                                                )}
                                            </td>
                                            <td className='px-3 py-2 text-center font-medium text-[var(--gray-12)]'>
                                              {line.Quantity?.['Invoice Value']}{' '}
                                              / {line.Quantity?.['PO Value']}
                                            </td>
                                            <td className='px-3 py-2 text-right font-medium text-[var(--gray-12)]'>
                                              ${line.Price?.['Invoice Value']} /
                                              ${line.Price?.['PO Value']}
                                            </td>
                                            <td className='px-3 py-2 text-right font-medium text-[var(--gray-12)]'>
                                              ${line.Amount?.['Invoice Value']}{' '}
                                              / ${line.Amount?.['PO Value']}
                                            </td>
                                            <td className='px-3 py-2 text-right'>
                                              <span
                                                className={cn(
                                                  'inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold',
                                                  Number(line['Line Score']) >=
                                                    100
                                                    ? 'border border-[var(--green-3)] bg-[var(--green-2)] text-[var(--green-9)]'
                                                    : 'border border-[var(--amber-3)] bg-[var(--amber-2)] text-[var(--amber-9)]',
                                                )}
                                              >
                                                {line['Line Score']}%
                                              </span>
                                            </td>
                                          </tr>
                                        ))}
                                      </tbody>
                                    </table>
                                  </div>
                                </div>
                              )}
                          </div>
                        </DetailReportView>
                      )}
                      {activeDetailView === 'duplicate_check' && (
                        <DetailReportView
                          icon={Layers}
                          statusType={isDuplicateInvoice ? 'danger' : 'success'}
                          title={t`Duplicate Payment Check`}
                          status={localizeRequestStatus(
                            i18n,
                            duplicateStatusLabel,
                          )}
                          onClose={() => setActiveDetailView(null)}
                        >
                          <div className='grid grid-cols-1 gap-4 md:grid-cols-2'>
                            <div className='space-y-3'>
                              <h4 className='text-xs font-semibold text-[var(--gray-12)]'>
                                {t`Historical Match & Integrity Results`}
                              </h4>
                              <div className='space-y-2.5 rounded-xl border border-[var(--gray-2)] bg-[var(--gray-2)]/50 p-3.5 text-xs'>
                                <div className='flex justify-between border-b border-[var(--gray-2)] pb-2'>
                                  <span className='font-medium text-[var(--gray-11)]'>
                                    {t`Cross-Check Status`}
                                  </span>
                                  <span
                                    className={cn(
                                      'font-semibold',
                                      isDuplicateInvoice
                                        ? 'text-[var(--red-9)]'
                                        : 'text-[var(--green-9)]',
                                    )}
                                  >
                                    {isDuplicateInvoice
                                      ? duplicateCheck?.status &&
                                        isDuplicateText(duplicateCheck.status)
                                        ? duplicateCheck.status
                                        : 'Duplicate Detected'
                                      : duplicateCheck?.status ||
                                        'Passed (No Duplicates)'}
                                  </span>
                                </div>
                                <div className='flex justify-between border-b border-[var(--gray-2)] pb-2'>
                                  <span className='font-medium text-[var(--gray-11)]'>
                                    {t`Error Severity`}
                                  </span>
                                  <span className='font-semibold text-[var(--gray-13)]'>
                                    {resolvedAgentData?.invoice_errors
                                      ?.severity || 'NONE'}
                                  </span>
                                </div>
                                <div className='flex justify-between border-b border-[var(--gray-2)] pb-2'>
                                  <span className='font-medium text-[var(--gray-11)]'>
                                    {t`Invoice Ref`}
                                  </span>
                                  <span className='font-semibold text-[var(--gray-13)]'>
                                    {resolvedAgentData?.[
                                      'Extracted Invoice JSON'
                                    ]?.invoice_header?.['Invoice No'] ||
                                      formModel?.['Invoice Number'] ||
                                      formModel?.['Invoice No'] ||
                                      selectedItem?.invoiceNumber ||
                                      'N/A'}
                                  </span>
                                </div>
                                <div className='flex justify-between border-b border-[var(--gray-2)] pb-2'>
                                  <span className='font-medium text-[var(--gray-11)]'>
                                    {t`Vendor Name`}
                                  </span>
                                  <span className='font-semibold text-[var(--gray-13)]'>
                                    {resolvedAgentData?.[
                                      'Extracted Invoice JSON'
                                    ]?.invoice_header?.['Vendor Name'] ||
                                      resolvedAgentData?.po_row?.Supplier ||
                                      formModel?.['Supplier Name'] ||
                                      formModel?.['Vendor Name'] ||
                                      selectedItem?.vendorName ||
                                      'N/A'}
                                  </span>
                                </div>
                                <div className='flex flex-col gap-1.5 pt-1'>
                                  <div className='flex items-center gap-1.5'>
                                    <AiBrandIcon className='size-[14px] shrink-0' />
                                    <span className='font-medium text-[var(--gray-11)]'>
                                      {t`AI Insight`}
                                    </span>
                                  </div>
                                  <span className='leading-normal font-medium text-[var(--gray-13)]'>
                                    {duplicateCheck?.message ||
                                      duplicateCheck?.ai_insight ||
                                      (isDuplicateInvoice
                                        ? 'A matching invoice already exists in the historical ERP records.'
                                        : 'No duplicate records found in historical ERP database.')}
                                  </span>
                                </div>
                              </div>
                            </div>
                            <div className='space-y-3'>
                              <h4 className='text-xs font-semibold text-[var(--gray-12)]'>
                                {t`Security & Auditing Policy`}
                              </h4>
                              <div className='space-y-2.5 rounded-xl border border-[var(--gray-2)] bg-[var(--gray-2)]/50 p-3.5 text-xs leading-relaxed'>
                                <p className='text-[var(--gray-11)]'>
                                  {t`Double-payment prevention checks analyze historical invoices by combining:`}
                                </p>
                                <ul className='list-disc space-y-1.5 pl-4 text-[var(--gray-11)]'>
                                  <li>{t`Supplier tax identity and banking details.`}</li>
                                  <li>{t`Exact Invoice Number string similarity.`}</li>
                                  <li>{t`Grand Total and individual line-item value mapping.`}</li>
                                </ul>
                              </div>
                            </div>
                          </div>
                        </DetailReportView>
                      )}
                      {activeDetailView === 'supplier_verification' && (
                        <DetailReportView
                          icon={Store}
                          title={t`Supplier Verification Registry`}
                          status={localizeRequestStatus(
                            i18n,
                            resolvedAgentData?.supplier_validation?.status ||
                              supplierCheckState.data?.status ||
                              'Verified',
                          )}
                          statusType={
                            resolvedAgentData?.supplier_validation?.status ===
                              'ACTIVE' ||
                            supplierCheckState.data?.statusType === 'success'
                              ? 'success'
                              : 'warning'
                          }
                          onClose={() => setActiveDetailView(null)}
                        >
                          <div className='grid grid-cols-1 gap-4 md:grid-cols-2'>
                            <div className='space-y-3'>
                              <h4 className='text-xs font-semibold text-[var(--gray-12)]'>
                                {t`Supplier Details`}
                              </h4>
                              <div className='space-y-2.5 rounded-xl border border-[var(--gray-2)] bg-[var(--gray-2)]/50 p-3.5 text-xs'>
                                <div className='flex justify-between border-b border-[var(--gray-2)] pb-2'>
                                  <span className='font-medium text-[var(--gray-11)]'>
                                    {t`Vendor Name`}
                                  </span>
                                  <span className='font-semibold text-[var(--gray-13)]'>
                                    {resolvedAgentData?.supplier_validation
                                      ?.vendor_master_match ||
                                      resolvedAgentData?.po_row?.Supplier ||
                                      resolvedAgentData?.[
                                        'Extracted Invoice JSON'
                                      ]?.invoice_header?.['Vendor Name'] ||
                                      'Steel & More Inc.'}
                                  </span>
                                </div>
                                <div className='flex justify-between border-b border-[var(--gray-2)] pb-2'>
                                  <span className='font-medium text-[var(--gray-11)]'>
                                    {t`Supplier Status`}
                                  </span>
                                  <span className='font-semibold text-[var(--green-9)]'>
                                    {resolvedAgentData?.supplier_validation
                                      ?.status || 'ACTIVE'}
                                  </span>
                                </div>
                                <div className='flex flex-col gap-1 border-b border-[var(--gray-2)] pb-2'>
                                  <span className='font-medium text-[var(--gray-11)]'>
                                    {t`Verification Rationale`}
                                  </span>
                                  <span className='font-semibold text-[var(--gray-13)]'>
                                    {resolvedAgentData?.supplier_validation
                                      ?.validation_details?.reason ||
                                      supplierCheckState.data?.value ||
                                      'Invoice vendor matches PO vendor.'}
                                  </span>
                                </div>
                                <div className='flex justify-between'>
                                  <span className='font-medium text-[var(--gray-11)]'>
                                    {t`Mismatches`}
                                  </span>
                                  <span className='font-semibold text-[var(--gray-13)]'>
                                    {resolvedAgentData?.supplier_validation
                                      ?.mismatch?.length || 0}{' '}
                                    {t`Mismatches Found`}
                                  </span>
                                </div>
                              </div>
                            </div>
                            <div className='space-y-3'>
                              <h4 className='text-xs font-semibold text-[var(--gray-12)]'>
                                {t`Registry Verification Log`}
                              </h4>
                              <div className='space-y-2.5 rounded-xl border border-[var(--gray-2)] bg-[var(--gray-2)]/50 p-3.5 text-xs leading-relaxed'>
                                <p className='text-[var(--gray-12)]'>
                                  {t`Verification checks supplier address registry, bank details, and business license status against corporate supplier directories and compliance watchlists.`}
                                </p>
                              </div>
                            </div>
                          </div>
                        </DetailReportView>
                      )}
                      {activeDetailView === 'receipt_matching' &&
                        receiptMatching && (
                          <DetailReportView
                            icon={PackageCheck}
                            status={receiptLabel(receiptMatching.status)}
                            statusType={receiptTone(receiptMatching.status)}
                            title={t`Goods Receipt Matching`}
                            onClose={() => setActiveDetailView(null)}
                          >
                            <ReceiptMatchReport matching={receiptMatching} />
                          </DetailReportView>
                        )}
                      {activeDetailView === 'gl_matching' && (
                        <DetailReportView
                          icon={ListFilter}
                          title={t`GL Account Matching Report`}
                          status={localizeRequestStatus(
                            i18n,
                            glValidationDisplay?.status || 'Not Available',
                          )}
                          statusType={
                            glValidationDisplay?.statusType || 'default'
                          }
                          onClose={() => setActiveDetailView(null)}
                        >
                          <div className='grid grid-cols-2 gap-4'>
                            <div className='space-y-3'>
                              <h4 className='text-xs font-semibold text-[var(--gray-12)]'>
                                {t`Suggested Allocation`}
                              </h4>
                              <div className='space-y-2.5 rounded-xl border border-[var(--gray-2)] bg-[var(--gray-2)]/50 p-3.5 text-xs'>
                                <div className='flex justify-between border-b border-[var(--gray-2)] pb-2'>
                                  <span className='font-medium text-[var(--gray-11)]'>
                                    {t`Matched GL Account`}
                                  </span>
                                  <span className='font-semibold text-[var(--gray-13)]'>
                                    {glValidationDisplay?.account ||
                                      'No account matched'}
                                  </span>
                                </div>
                                {(resolvedAgentData?.gl_validation?.reason ||
                                  resolvedAgentData?.gl_matching?.reason) && (
                                  <div className='mt-1 flex flex-col gap-1 border-t border-[var(--gray-2)] pt-2'>
                                    <span className='font-medium text-[var(--gray-11)]'>
                                      Matching Rationale
                                    </span>
                                    <span className='leading-normal font-medium text-[var(--gray-12)]'>
                                      {resolvedAgentData?.gl_validation
                                        ?.reason ||
                                        resolvedAgentData?.gl_matching?.reason}
                                    </span>
                                  </div>
                                )}
                              </div>
                            </div>
                            {glLinesOf(resolvedAgentData).length > 0 ? (
                              <GlLineAccounts
                                lines={glLinesOf(resolvedAgentData)}
                              />
                            ) : (
                              <div className='space-y-3'>
                                <h4 className='text-xs font-semibold text-[var(--gray-12)]'>
                                  Allocation Rules
                                </h4>
                                <div className='space-y-2.5 rounded-xl border border-[var(--gray-2)] bg-[var(--gray-2)]/50 p-3.5 text-xs leading-relaxed'>
                                  <p className='text-[var(--gray-11)]'>
                                    GL matching translates plain-text line-item
                                    descriptions into numerical corporate
                                    chart-of-account segments based on
                                    historical vendor spend patterns and machine
                                    learning classifications.
                                  </p>
                                </div>
                              </div>
                            )}
                          </div>
                        </DetailReportView>
                      )}
                      {activeDetailView === 'payment_terms' && (
                        <DetailReportView
                          icon={Calendar}
                          title={t`Payment Terms Analysis`}
                          onClose={() => setActiveDetailView(null)}
                        >
                          <div className='grid grid-cols-1 gap-4 md:grid-cols-2'>
                            <div className='space-y-3'>
                              <h4 className='text-xs font-semibold text-[var(--gray-12)]'>
                                {t`Payment Deadlines & Terms`}
                              </h4>
                              <div className='space-y-2.5 rounded-xl border border-[var(--gray-2)] bg-[var(--gray-2)]/50 p-3.5 text-xs'>
                                <div className='flex items-center justify-between border-b border-[var(--gray-2)] pb-2'>
                                  <span className='font-medium text-[var(--gray-11)]'>
                                    {t`Payment Terms`}
                                  </span>
                                  <span className='font-semibold text-[var(--gray-13)]'>
                                    {resolvedAgentData?.payment_terms?.raw ||
                                      resolvedAgentData?.[
                                        'Extracted Invoice JSON'
                                      ]?.invoice_header?.TERMS ||
                                      paymentTermsDisplay.termsDisplay}
                                  </span>
                                </div>
                                <div className='flex items-center justify-between border-b border-[var(--gray-2)] pb-2'>
                                  <span className='font-medium text-[var(--gray-11)]'>
                                    {t`SAP Invoice Status`}
                                  </span>
                                  <span
                                    className={cn(
                                      'inline-flex items-center rounded-md border px-2 py-0.5 text-[10px] font-semibold',
                                      getStatusBorderStyles(
                                        isRequestCompleted ? 'success' : 'info',
                                      ),
                                    )}
                                  >
                                    {isRequestCompleted
                                      ? agentData?.sapInvoiceStatus ||
                                        agentData?.sap_invoice_status ||
                                        (completionCard.kind === 'payment'
                                          ? 'Paid'
                                          : completionCard.value)
                                      : agentData?.sapInvoiceStatus ||
                                        agentData?.sap_invoice_status ||
                                        agentData?.po_row?.sap_invoice_status ||
                                        agentData?.po_row?.[
                                          'SAP Invoice Status'
                                        ] ||
                                        'Follow-On Documents'}
                                  </span>
                                </div>
                                {!isRequestCompleted && (
                                  <div className='flex items-center justify-between border-b border-[var(--gray-2)] pb-2'>
                                    <span className='font-medium text-[var(--gray-11)]'>
                                      {t`Days`}
                                    </span>
                                    <span
                                      className={cn(
                                        'inline-flex items-center rounded-md border px-2 py-0.5 text-[10px] font-semibold',
                                        getStatusBorderStyles(
                                          paymentTermsDisplay.statusType,
                                        ),
                                      )}
                                    >
                                      {paymentTermsDisplay.daysText
                                        ? paymentTermsDisplay.daysText.replace(
                                            /days/i,
                                            'Days',
                                          )
                                        : '0 Days'}
                                    </span>
                                  </div>
                                )}
                                {isRequestCompleted &&
                                  completionCard.system && (
                                    <div className='flex items-center justify-between border-b border-[var(--gray-2)] pb-2'>
                                      <span className='font-medium text-[var(--gray-11)]'>
                                        {t`ERP System`}
                                      </span>
                                      <span className='inline-flex items-center rounded-md border border-[var(--purple-3)] bg-[var(--purple-1)] px-2 py-0.5 text-[10px] font-semibold text-[var(--purple-9)]'>
                                        {formatErpSystem(completionCard.system)}
                                      </span>
                                    </div>
                                  )}
                                <div className='flex items-center justify-between border-b border-[var(--gray-2)] pb-2'>
                                  <span className='font-medium text-[var(--gray-11)]'>
                                    {t`Invoice Date`}
                                  </span>
                                  <span className='font-semibold text-[var(--gray-13)]'>
                                    {resolvedAgentData?.payment_terms
                                      ?.invoice_date ||
                                      resolvedAgentData?.[
                                        'Extracted Invoice JSON'
                                      ]?.invoice_header?.['Invoice Date'] ||
                                      formModel?.['Invoice Date'] ||
                                      selectedItem?.invoiceDate ||
                                      'N/A'}
                                  </span>
                                </div>
                                {isRequestCompleted ? (
                                  <div className='flex items-center justify-between'>
                                    <span className='font-medium text-[var(--gray-11)]'>
                                      {completionCard.kind === 'payment'
                                        ? t`Paid Date`
                                        : t`Completed Date`}
                                    </span>
                                    <span className='font-semibold text-[var(--gray-13)]'>
                                      {agentData?.payment_date ||
                                        agentData?.paymentDate ||
                                        (selectedItem?.completedAtUtc
                                          ? dayjs(
                                              selectedItem.completedAtUtc,
                                            ).format('YYYY-MM-DD')
                                          : selectedItem?.completedAt
                                            ? dayjs(
                                                selectedItem.completedAt,
                                              ).format('YYYY-MM-DD')
                                            : agentData?.completedAt
                                              ? dayjs(
                                                  agentData.completedAt,
                                                ).format('YYYY-MM-DD')
                                              : dayjs().format('YYYY-MM-DD'))}
                                    </span>
                                  </div>
                                ) : (
                                  <div className='flex items-center justify-between'>
                                    <span className='font-medium text-[var(--gray-11)]'>
                                      {t`Due Date`}
                                    </span>
                                    <span className='font-semibold text-[var(--gray-13)]'>
                                      {resolvedAgentData?.payment_terms
                                        ?.due_date ||
                                        resolvedAgentData?.[
                                          'Extracted Invoice JSON'
                                        ]?.invoice_header?.['Due Date'] ||
                                        extractDueDate(
                                          selectedItem,
                                          agentData,
                                          formModel,
                                        )}
                                    </span>
                                  </div>
                                )}
                              </div>
                            </div>
                            <div className='space-y-3'>
                              <h4 className='text-xs font-semibold text-[var(--gray-12)]'>
                                {isRequestCompleted
                                  ? completionCard.kind === 'payment'
                                    ? t`Payment Completion Insights`
                                    : t`Completion Insights`
                                  : t`Deadlines & Penalty Insights`}
                              </h4>
                              <div className='space-y-2.5 rounded-xl border border-[var(--gray-2)] bg-[var(--gray-2)]/50 p-3.5 text-xs leading-relaxed'>
                                <p className='text-[var(--gray-12)]'>
                                  {isRequestCompleted
                                    ? completionCard.kind === 'payment'
                                      ? completionCard.system
                                        ? t`Invoice payment has been successfully processed and synced with ERP database (${formatErpSystem(completionCard.system)}). No outstanding balance or late penalties remain.`
                                        : t`Invoice payment has been successfully processed. No outstanding balance or late penalties remain.`
                                      : t`This request has ended at "${completionCard.value}".`
                                    : t`Payment terms are verified by cross-referencing values extracted from invoice headers against agreed vendor contract parameters. Late fees may apply if settlement exceeds due date boundaries.`}
                                </p>
                              </div>
                            </div>
                          </div>
                        </DetailReportView>
                      )}
                      {activeDetailView === 'matter_validation' && (
                        <DetailReportView
                          icon={Briefcase}
                          title={t`Legal Matter Association Check`}
                          status={localizeRequestStatus(
                            i18n,
                            matterLabel(
                              resolvedAgentData?.matter_validation?.status ||
                                'NOT_PRESENT',
                            ),
                          )}
                          statusType={matterTone(
                            resolvedAgentData?.matter_validation?.status,
                          )}
                          onClose={() => setActiveDetailView(null)}
                        >
                          <div className='grid grid-cols-1 gap-4 md:grid-cols-2'>
                            <div className='space-y-3'>
                              <h4 className='text-xs font-semibold text-[var(--gray-12)]'>
                                {t`Associated Entity`}
                              </h4>
                              <div className='space-y-2.5 rounded-xl border border-[var(--gray-2)] bg-[var(--gray-2)]/50 p-3.5 text-xs'>
                                <div className='flex justify-between border-b border-[var(--gray-2)] pb-2'>
                                  <span className='font-medium text-[var(--gray-11)]'>
                                    {t`Matter Reference`}
                                  </span>
                                  <span className='font-semibold text-[var(--gray-13)]'>
                                    {resolvedAgentData?.matter_validation
                                      ?.matter_id || 'Not Present'}
                                  </span>
                                </div>
                                {resolvedAgentData?.matter_validation
                                  ?.client_name && (
                                  <div className='flex justify-between border-b border-[var(--gray-2)] pb-2'>
                                    <span className='font-medium text-[var(--gray-11)]'>
                                      {t`Client`}
                                    </span>
                                    <span className='font-semibold text-[var(--gray-13)]'>
                                      {
                                        resolvedAgentData.matter_validation
                                          .client_name
                                      }
                                    </span>
                                  </div>
                                )}
                                <div className='flex justify-between border-b border-[var(--gray-2)] pb-2'>
                                  <span className='font-medium text-[var(--gray-11)]'>
                                    {t`Needs Manual Entry`}
                                  </span>
                                  <span className='font-semibold text-[var(--amber-9)]'>
                                    {resolvedAgentData?.matter_validation
                                      ?.needs_manual_entry
                                      ? t`Yes`
                                      : t`No`}
                                  </span>
                                </div>
                                {resolvedAgentData?.matter_validation
                                  ?.validation_details?.reason && (
                                  <div className='mt-1 flex flex-col gap-1 border-t border-[var(--gray-2)] pt-2'>
                                    <span className='font-medium text-[var(--gray-11)]'>
                                      {t`Compliance Note`}
                                    </span>
                                    <span className='text-[11px] leading-normal font-medium text-[var(--gray-12)]'>
                                      {
                                        resolvedAgentData.matter_validation
                                          .validation_details.reason
                                      }
                                    </span>
                                  </div>
                                )}
                              </div>
                            </div>
                            <div className='space-y-3'>
                              <h4 className='text-xs font-semibold text-[var(--gray-12)]'>
                                {t`Matter Validation Rules`}
                              </h4>
                              <div className='space-y-2.5 rounded-xl border border-[var(--gray-2)] bg-[var(--gray-2)]/50 p-3.5 text-xs leading-relaxed'>
                                <p className='text-[var(--gray-11)]'>
                                  {t`Corporate legal invoices are checked for compliance against corporate billing guidelines, valid client matter IDs, and active legal budgets.`}
                                </p>
                              </div>
                            </div>
                          </div>
                        </DetailReportView>
                      )}
                      {activeDetailView === 'back_order' && (
                        <DetailReportView
                          icon={PackageX}
                          title={t`Back Order Reconciliation`}
                          status={
                            backOrder?.recommendation
                              ? formatAgentStatusLabel(backOrder.recommendation)
                              : backOrderDisplay?.status || t`Detected`
                          }
                          statusType={
                            backOrder?.recommendation === 'REJECT_TRANSACTION'
                              ? 'danger'
                              : 'warning'
                          }
                          onClose={() => setActiveDetailView(null)}
                        >
                          {(() => {
                            const currentData =
                              activeBackOrderTab === 'current'
                                ? backOrder
                                : MOCK_PREVIOUS_BACKORDERS[
                                    activeBackOrderTab
                                  ] || {}
                            const items = currentData?.missing_qty_by_item || []
                            // The invoice's own currency first (a CAD invoice shows CAD), then the PO's, then "$".
                            const currencySymbol =
                              agentData?.['Extracted Invoice JSON']
                                ?.invoice_header?.Currency ||
                              agentData?.po_row?.Currency ||
                              '$'

                            const totalInvoiceAmt = items.reduce(
                              (sum: number, r: any) => {
                                const val =
                                  r.amount !== undefined && r.amount > 0
                                    ? r.amount
                                    : (r.invoice_qty || 0) * (r.price || 0)
                                return sum + val
                              },
                              0,
                            )
                            const invoiceAmount = totalInvoiceAmt
                            const linesReceivedCount = items.filter(
                              (r: any) => (r.invoice_qty || 0) > 0,
                            ).length
                            const totalLines = items.length
                            const pendingItemsCount = items.filter(
                              (r: any) => (r.remaining || 0) > 0,
                            ).length
                            const totalPoQty = items.reduce(
                              (sum: number, r: any) => {
                                const rowPo =
                                  r.po_qty !== undefined && r.po_qty !== null
                                    ? r.po_qty
                                    : (r.invoice_qty || 0) +
                                        (r.remaining || 0) || 1
                                return sum + rowPo
                              },
                              0,
                            )
                            const totalReceivedUnits = items.reduce(
                              (sum: number, r: any) =>
                                sum + (r.invoice_qty || 0),
                              0,
                            )
                            const totalRemainingUnits = items.reduce(
                              (sum: number, r: any) => sum + (r.remaining || 0),
                              0,
                            )
                            const stillPendingVal = items.reduce(
                              (sum: number, r: any) =>
                                sum + (r.remaining || 0) * (r.price || 0),
                              0,
                            )
                            const overallPct =
                              totalPoQty > 0
                                ? Math.max(
                                    0,
                                    Math.min(
                                      100,
                                      Math.round(
                                        ((totalPoQty - totalRemainingUnits) /
                                          totalPoQty) *
                                          100,
                                      ),
                                    ),
                                  )
                                : 100

                            const currentRec =
                              activeBackOrderTab === 'current'
                                ? backOrder?.recommendation
                                : MOCK_PREVIOUS_BACKORDERS[activeBackOrderTab]
                                    ?.recommendation

                            const statusExplanation = (() => {
                              if (
                                currentData?.reason &&
                                String(currentData.reason).trim()
                              ) {
                                return String(currentData.reason).trim()
                              }
                              if (totalRemainingUnits > 0) {
                                return t`PO fulfillment is partial: ${totalRemainingUnits} unit${totalRemainingUnits === 1 ? '' : 's'} across ${pendingItemsCount} line item${pendingItemsCount === 1 ? '' : 's'} remain unfulfilled. This invoice accounts for ${totalReceivedUnits} of ${totalPoQty} ordered units.`
                              }
                              return t`All purchase order quantities match this invoice. No outstanding back orders detected.`
                            })()

                            const recommendationGuidance = (() => {
                              const r = String(currentRec || '').toUpperCase()
                              if (r.includes('WAIT')) {
                                return t`Hold balance or keep PO open. Track remaining units under backorder until the supplemental shipment and invoice arrive.`
                              }
                              if (r.includes('REJECT')) {
                                return t`Flag or reject transaction. Short shipment deviates from the vendor purchase agreement without prior authorization.`
                              }
                              if (r.includes('CONTACT')) {
                                return t`Contact vendor for estimated delivery schedule on remaining backordered quantities.`
                              }
                              if (r.includes('CANCEL')) {
                                return t`Close out remaining purchase order quantities and request a credit memo or amended PO.`
                              }
                              return t`Review line item fulfillment against purchase order terms and vendor delivery schedule.`
                            })()

                            const currentInvoiceNo =
                              firstPlaygroundValue(
                                formModel?.['Invoice Number'],
                                formModel?.['Invoice No'],
                                formModel?.['invoice_number'],
                                formModel?.['invoice_no'],
                                selectedItem?.invoiceNumber,
                              ) || 'INV-4402'

                            return (
                              <div className='space-y-4'>
                                {/* AI Insight & Back Order Analysis Banner */}
                                <div className='flex items-start gap-3 rounded-xl border border-[var(--purple-3)] bg-[var(--purple-1)] p-3.5 text-xs text-[var(--purple-11)] shadow-xs'>
                                  <AiBrandIcon
                                    className='mt-0.5 size-4.5 shrink-0 text-[var(--purple-9)]'
                                    variant='outline-purple'
                                  />
                                  <div className='space-y-1'>
                                    <div className='flex items-center gap-1.5 text-xs font-semibold text-[var(--purple-12)]'>
                                      {t`AI Insight & Back Order Analysis`}
                                    </div>
                                    <p className='leading-relaxed font-medium text-[var(--purple-12)]'>
                                      {statusExplanation}
                                    </p>
                                    {recommendationGuidance && (
                                      <p className='border-t border-[var(--purple-3)]/60 pt-1 text-[11px] leading-relaxed text-[var(--purple-11)] opacity-90'>
                                        <span className='font-semibold text-[var(--purple-12)]'>
                                          {t`Recommended Action`}:{' '}
                                        </span>
                                        {recommendationGuidance}
                                      </p>
                                    )}
                                  </div>
                                </div>

                                {/* Previous tickets tabs if history exists */}
                                {Boolean(backOrder?.previous_id?.length) && (
                                  <div className='flex items-center gap-2 border-b border-[var(--gray-2)] pb-2 text-xs'>
                                    <button
                                      className={cn(
                                        'rounded-md px-2.5 py-1 font-semibold transition-all',
                                        activeBackOrderTab === 'current'
                                          ? 'border border-[var(--primary-4)] bg-[var(--primary-2)] text-[var(--primary-10)]'
                                          : 'text-[var(--gray-11)] hover:bg-[var(--gray-2)] hover:text-[var(--gray-13)]',
                                      )}
                                      onClick={() =>
                                        setActiveBackOrderTab('current')
                                      }
                                    >
                                      {currentInvoiceNo} ({t`Current`})
                                    </button>
                                    {backOrder.previous_id.map(
                                      (prevId: string) => (
                                        <button
                                          key={prevId}
                                          className={cn(
                                            'rounded-md px-2.5 py-1 font-semibold transition-all',
                                            activeBackOrderTab === prevId
                                              ? 'border border-[var(--primary-4)] bg-[var(--primary-2)] text-[var(--primary-10)]'
                                              : 'text-[var(--gray-11)] hover:bg-[var(--gray-2)] hover:text-[var(--gray-13)]',
                                          )}
                                          onClick={() =>
                                            setActiveBackOrderTab(prevId)
                                          }
                                        >
                                          {prevId} ({t`Prior Ticket`})
                                        </button>
                                      ),
                                    )}
                                  </div>
                                )}

                                {/* Fulfillment & Ledger Summary Cards */}
                                <div className='space-y-2.5'>
                                  <h4 className='text-xs font-semibold text-[var(--gray-12)]'>
                                    {t`Fulfillment & Ledger Summary`}
                                  </h4>
                                  <div className='grid grid-cols-2 gap-2.5 rounded-xl border border-[var(--gray-2)] bg-[var(--gray-2)]/50 p-3 text-xs sm:grid-cols-4'>
                                    <div className='space-y-0.5'>
                                      <span className='text-[11px] font-medium text-[var(--gray-10)]'>
                                        {t`Invoice Amount`}
                                      </span>
                                      <p className='text-sm font-bold text-[var(--gray-13)]'>
                                        {currencySymbol}{' '}
                                        {invoiceAmount.toFixed(2)}
                                      </p>
                                    </div>
                                    <div className='space-y-0.5'>
                                      <span className='text-[11px] font-medium text-[var(--gray-10)]'>
                                        {t`Lines Invoiced`}
                                      </span>
                                      <p className='text-sm font-bold text-[var(--green-9)]'>
                                        {linesReceivedCount} of {totalLines}
                                      </p>
                                    </div>
                                    <div className='space-y-0.5'>
                                      <span className='text-[11px] font-medium text-[var(--gray-10)]'>
                                        {t`Pending Items`}
                                      </span>
                                      <p
                                        className={cn(
                                          'text-sm font-bold',
                                          pendingItemsCount > 0
                                            ? 'text-[var(--orange-9)]'
                                            : 'text-[var(--green-9)]',
                                        )}
                                      >
                                        {pendingItemsCount}{' '}
                                        {pendingItemsCount === 1
                                          ? t`item`
                                          : t`items`}{' '}
                                        ({totalRemainingUnits} {t`units`})
                                      </p>
                                    </div>
                                    <div className='space-y-0.5'>
                                      <span className='text-[11px] font-medium text-[var(--gray-10)]'>
                                        {t`Pending PO Balance`}
                                      </span>
                                      <p
                                        className={cn(
                                          'text-sm font-bold',
                                          stillPendingVal > 0
                                            ? 'text-[var(--orange-9)]'
                                            : 'text-[var(--gray-13)]',
                                        )}
                                      >
                                        {currencySymbol}{' '}
                                        {stillPendingVal.toFixed(2)}
                                      </p>
                                    </div>
                                  </div>
                                </div>

                                {/* Line Items Reconciliation Table */}
                                <div className='space-y-2.5'>
                                  <div className='flex items-center justify-between'>
                                    <h4 className='flex items-center gap-2 text-xs font-semibold text-[var(--gray-12)]'>
                                      <Icon
                                        className='h-4 w-4 text-[var(--gray-11)]'
                                        name='tabler:list-check'
                                      />
                                      <span>{t`PO Line Items & Backorder Reconciliation`}</span>
                                    </h4>
                                    <span className='inline-flex items-center gap-1 rounded-md border border-[var(--primary-3)] bg-[var(--primary-1)] px-2 py-0.5 text-[10px] font-semibold text-[var(--primary-10)]'>
                                      <Icon
                                        className='h-3 w-3 shrink-0 text-[var(--primary-9)]'
                                        name='tabler:list-check'
                                      />
                                      <span>
                                        {items.length}{' '}
                                        {items.length === 1
                                          ? t`Line Item`
                                          : t`Line Items`}
                                      </span>
                                    </span>
                                  </div>

                                  <div className='overflow-x-auto rounded-xl border border-[var(--gray-2)] bg-surface'>
                                    <table className='w-full border-collapse text-left text-xs'>
                                      <thead>
                                        <tr className='border-b border-[var(--gray-2)] bg-[var(--gray-2)]/50 text-[11px] font-semibold text-[var(--gray-11)]'>
                                          <th className='w-12 px-3 py-2 text-center'>
                                            #
                                          </th>
                                          <th className='px-3 py-2'>
                                            {t`Line Item Description`}
                                          </th>
                                          <th className='px-3 py-2 text-center'>
                                            {t`PO Qty`}
                                          </th>
                                          <th className='px-3 py-2 text-center'>
                                            {t`Invoiced Qty`}
                                          </th>
                                          <th className='px-3 py-2 text-center'>
                                            {t`Balance Qty`}
                                          </th>
                                          <th className='px-3 py-2 text-center'>
                                            {t`Fulfillment`}
                                          </th>
                                          <th className='px-3 py-2 text-right'>
                                            {t`Unit Price`}
                                          </th>
                                          <th className='px-3 py-2 text-right'>
                                            {t`Invoice Total`}
                                          </th>
                                        </tr>
                                      </thead>
                                      <tbody className='divide-y divide-[var(--gray-2)]'>
                                        {items.length === 0 ? (
                                          <tr>
                                            <td
                                              className='py-8 text-center text-[var(--gray-10)]'
                                              colSpan={8}
                                            >
                                              {t`No line items found for this back order record`}
                                            </td>
                                          </tr>
                                        ) : (
                                          items.map((row: any, idx: number) => {
                                            const desc =
                                              row.description?.trim() ||
                                              'Unmapped item'
                                            const invQty = row.invoice_qty ?? 0
                                            const poQty =
                                              row.po_qty !== undefined &&
                                              row.po_qty !== null
                                                ? row.po_qty
                                                : invQty +
                                                    (row.remaining ?? 0) || 1
                                            const price = row.price ?? 0
                                            const receivedVal =
                                              row.amount !== undefined &&
                                              row.amount > 0
                                                ? row.amount
                                                : invQty * price
                                            const remaining = row.remaining ?? 0
                                            const totalReceived =
                                              poQty - remaining
                                            const pct = Math.max(
                                              0,
                                              Math.min(
                                                100,
                                                Math.round(
                                                  (totalReceived / poQty) * 100,
                                                ),
                                              ),
                                            )

                                            return (
                                              <tr
                                                className='transition-colors hover:bg-[var(--gray-1)]'
                                                key={`${row.po_line_id || idx}-${desc}`}
                                              >
                                                <td className='px-3 py-2 text-center font-mono text-[11px] text-[var(--gray-10)]'>
                                                  {row.po_line_id || idx + 1}
                                                </td>
                                                <td className='px-3 py-2 font-medium text-[var(--gray-13)]'>
                                                  <div className='flex items-center gap-2'>
                                                    <span className='font-semibold text-[var(--gray-13)]'>
                                                      {desc}
                                                    </span>
                                                    {row.reason && (
                                                      <span className='py-0.2 inline-flex items-center rounded border border-[var(--orange-3)] bg-[var(--orange-1)] px-1.5 text-[10px] font-semibold text-[var(--orange-9)]'>
                                                        {row.reason ===
                                                        'SHORT_SHIP'
                                                          ? t`Short Ship`
                                                          : row.reason}
                                                      </span>
                                                    )}
                                                  </div>
                                                </td>
                                                <td className='px-3 py-2 text-center font-bold text-[var(--gray-13)]'>
                                                  {poQty}
                                                </td>
                                                <td
                                                  className={cn(
                                                    'px-3 py-2 text-center font-bold',
                                                    invQty > 0
                                                      ? 'text-[var(--green-9)]'
                                                      : 'text-[var(--gray-9)]',
                                                  )}
                                                >
                                                  {invQty > 0 ? invQty : '—'}
                                                </td>
                                                <td className='px-3 py-2 text-center font-bold'>
                                                  {remaining > 0 ? (
                                                    <span className='text-[var(--orange-9)]'>
                                                      {remaining} {t`pending`}
                                                    </span>
                                                  ) : (
                                                    <span className='text-[var(--gray-10)]'>
                                                      0
                                                    </span>
                                                  )}
                                                </td>
                                                <td className='px-3 py-2 text-center'>
                                                  <span
                                                    className={cn(
                                                      'inline-flex items-center rounded border px-1.5 py-0.5 text-[10px] font-semibold',
                                                      getPctColorClass(pct),
                                                    )}
                                                  >
                                                    {pct}%
                                                  </span>
                                                </td>
                                                <td className='px-3 py-2 text-right font-medium text-[var(--gray-12)]'>
                                                  {currencySymbol}{' '}
                                                  {price.toFixed(2)}
                                                </td>
                                                <td className='px-3 py-2 text-right font-bold text-[var(--gray-13)]'>
                                                  {receivedVal > 0
                                                    ? `${currencySymbol} ${receivedVal.toFixed(2)}`
                                                    : '—'}
                                                </td>
                                              </tr>
                                            )
                                          })
                                        )}
                                      </tbody>
                                      <tfoot className='border-t border-[var(--gray-2)] bg-[var(--gray-2)]/50 text-[11px] font-semibold text-[var(--gray-11)]'>
                                        <tr>
                                          <td
                                            className='px-3 py-2 font-medium'
                                            colSpan={2}
                                          >
                                            {items.length}{' '}
                                            {items.length === 1
                                              ? t`line item reconciled`
                                              : t`line items reconciled`}
                                          </td>
                                          <td className='px-3 py-2 text-center font-bold text-[var(--gray-13)]'>
                                            {totalPoQty}
                                          </td>
                                          <td className='px-3 py-2 text-center font-bold text-[var(--green-9)]'>
                                            {totalReceivedUnits}
                                          </td>
                                          <td className='px-3 py-2 text-center font-bold text-[var(--orange-9)]'>
                                            {totalRemainingUnits > 0
                                              ? `${totalRemainingUnits} pending`
                                              : '0'}
                                          </td>
                                          <td className='px-3 py-2 text-center font-bold'>
                                            {overallPct}%
                                          </td>
                                          <td className='px-3 py-2' />
                                          <td className='px-3 py-2 text-right font-black text-[var(--gray-13)]'>
                                            {currencySymbol}{' '}
                                            {totalInvoiceAmt.toFixed(2)}
                                          </td>
                                        </tr>
                                      </tfoot>
                                    </table>
                                  </div>
                                </div>
                              </div>
                            )
                          })()}
                        </DetailReportView>
                      )}
                    </>
                  ) : (
                    <>
                      {activeTab === 'summary' && (
                        <div className='minimal-scrollbar grid flex-1 [scrollbar-color:auto] [scrollbar-gutter:stable] grid-cols-1 gap-x-4 gap-y-2 overflow-y-auto py-4 pr-0 pl-1 md:grid-cols-2'>
                          {!formModel ||
                          Object.keys(formModel).length === 0 ||
                          !Object.values(formModel).some(
                            hasMeaningfulScalarValue,
                          )
                            ? [
                                'Supplier Name',
                                'Invoice Number',
                                'Invoice Date',
                                'Invoice Amount',
                                'PO Number',
                                'Payment Terms',
                                'Currency',
                                'Tax Amount',
                              ].map((label) => (
                                <FormCard
                                  fieldKey={label}
                                  icon={getFieldIcon(label)}
                                  isAutoOpened={Boolean(isAutoOpenedRequest)}
                                  isLoading={isCurrentlyProcessing}
                                  key={label}
                                  label={getFieldLabel(label)}
                                  options={getOptions(label)}
                                  poSourceLabel={poSourceLabel}
                                  poValue={getFieldPoValue(label)}
                                  type={getFieldType(label)}
                                  value={'-'}
                                  hasAppliedSuggestion={Boolean(
                                    appliedFieldSuggestions[label] ||
                                    appliedFieldSuggestions[
                                      label?.toLowerCase()?.trim()
                                    ],
                                  )}
                                  missing={isKanbanMissingMatch(
                                    kanbanMissingFieldIds,
                                    label,
                                  )}
                                  onApplySuggestion={(
                                    _source: string,
                                    appliedVal?: unknown,
                                  ) =>
                                    handleApplySuggestion(
                                      label,
                                      appliedVal ?? getFieldPoValue(label),
                                    )
                                  }
                                  onChange={(newVal: string) =>
                                    handleFieldChange(label, newVal)
                                  }
                                  onDismissSuggestion={() =>
                                    handleDismissSuggestion(label)
                                  }
                                  onFocus={(val: any) =>
                                    handleFieldFocus(val, label)
                                  }
                                />
                              ))
                            : (() => {
                                const seenDisplayLabels = new Set<string>()
                                const modelEntries = Object.entries(
                                  formModel || {},
                                )
                                if (formFieldRank) {
                                  // Stable sort: equal ranks keep their saved order.
                                  modelEntries.sort(
                                    ([a], [b]) =>
                                      formFieldRank(a) - formFieldRank(b),
                                  )
                                }
                                return modelEntries
                                  .filter(([key, val]) => {
                                    if (
                                      typeof val === 'object' &&
                                      val !== null
                                    ) {
                                      if ('Invoice Value' in val) {
                                        return true
                                      }
                                      return false
                                    }
                                    if (typeof val === 'string') {
                                      const trimmed = val.trim()
                                      if (
                                        trimmed.startsWith('[') &&
                                        trimmed.endsWith(']')
                                      )
                                        return false
                                      if (
                                        trimmed.startsWith('{') &&
                                        trimmed.endsWith('}')
                                      )
                                        return false
                                    }

                                    if (
                                      !allowedLabels ||
                                      allowedLabels.size === 0
                                    ) {
                                      return (
                                        hasMeaningfulScalarValue(val) ||
                                        isKanbanMissingMatch(
                                          kanbanMissingFieldIds,
                                          key,
                                        )
                                      )
                                    }

                                    return (
                                      allowedLabels.has(key) ||
                                      hasMeaningfulScalarValue(val) ||
                                      isKanbanMissingMatch(
                                        kanbanMissingFieldIds,
                                        key,
                                      )
                                    )
                                  })
                                  .filter(([key]) => {
                                    const displayLabel = getFieldLabel(key)
                                    const norm = (displayLabel || key)
                                      .toLowerCase()
                                      .replace(/[\s_-]+/g, '')
                                    if (seenDisplayLabels.has(norm))
                                      return false
                                    seenDisplayLabels.add(norm)
                                    return true
                                  })
                                  .map(([key, val]) => {
                                    const rawVal =
                                      val &&
                                      typeof val === 'object' &&
                                      'Invoice Value' in val
                                        ? val['Invoice Value']
                                        : val

                                    const displayLabel = getFieldLabel(key)
                                    const fieldType = getFieldType(
                                      displayLabel || key,
                                    )
                                    let displayValue =
                                      fieldType === 'date' &&
                                      (rawVal === null ||
                                        rawVal === undefined ||
                                        rawVal === '' ||
                                        rawVal === '-')
                                        ? null
                                        : rawVal || '-'

                                    if (
                                      typeof displayValue === 'string' &&
                                      ((displayLabel || key)
                                        .toLowerCase()
                                        .includes('invoice no') ||
                                        (displayLabel || key)
                                          .toLowerCase()
                                          .includes('invoice number'))
                                    ) {
                                      displayValue = displayValue
                                        .replace(
                                          /\s*PO\s*(Number|No|num|#)?:?\s*\d+/gi,
                                          '',
                                        )
                                        .trim()
                                    }

                                    return (
                                      <FormCard
                                        fieldKey={key}
                                        icon={getFieldIcon(displayLabel || key)}
                                        key={key}
                                        label={displayLabel}
                                        poSourceLabel={poSourceLabel}
                                        poValue={getFieldPoValue(key)}
                                        score={getFieldScore(key)}
                                        type={fieldType}
                                        value={displayValue}
                                        hasAppliedSuggestion={Boolean(
                                          appliedFieldSuggestions[key] ||
                                          appliedFieldSuggestions[
                                            key?.toLowerCase()?.trim()
                                          ] ||
                                          appliedFieldSuggestions[
                                            displayLabel
                                          ] ||
                                          appliedFieldSuggestions[
                                            displayLabel?.toLowerCase()?.trim()
                                          ],
                                        )}
                                        highlight={(() => {
                                          const normalized = (
                                            displayLabel || key
                                          ).toLowerCase()
                                          if (normalized.includes('due date'))
                                            return false
                                          return (
                                            normalized.includes('total') ||
                                            normalized === 'due' ||
                                            normalized.includes('total due')
                                          )
                                        })()}
                                        invoiceValue={
                                          getFieldInvoiceValue(key) ??
                                          displayValue
                                        }
                                        isAutoOpened={Boolean(
                                          isAutoOpenedRequest,
                                        )}
                                        isLoading={
                                          isCurrentlyProcessing &&
                                          (displayValue === null ||
                                            displayValue === undefined ||
                                            displayValue === '' ||
                                            displayValue === '-')
                                        }
                                        missing={isKanbanMissingMatch(
                                          kanbanMissingFieldIds,
                                          key,
                                        )}
                                        options={getOptions(
                                          displayLabel || key,
                                        )}
                                        onApplySuggestion={(
                                          _source: string,
                                          appliedVal?: unknown,
                                        ) =>
                                          handleApplySuggestion(
                                            key,
                                            appliedVal ?? getFieldPoValue(key),
                                          )
                                        }
                                        onChange={(newVal: string) =>
                                          handleFieldChange(key, newVal)
                                        }
                                        onDismissSuggestion={() =>
                                          handleDismissSuggestion(key)
                                        }
                                        onFocus={(val: any) =>
                                          handleFieldFocus(val, key)
                                        }
                                      />
                                    )
                                  })
                              })()}
                        </div>
                      )}
                      {activeTab === 'line_items' && (
                        <div className='flex-1 space-y-6 overflow-y-auto p-4'>
                          {/* PO Line Items Section */}
                          {poLineItems.length > 0 && (
                            <div className='space-y-2.5'>
                              <div className='flex items-center justify-between'>
                                <h4 className='flex items-center gap-1.5 text-xs font-bold tracking-tight text-[var(--gray-13)]'>
                                  <Icon
                                    className='h-4 w-4 text-[var(--orange-9)]'
                                    name='tabler:shopping-cart'
                                  />
                                  {t`PO Line Items`} ({poLineItems.length})
                                </h4>
                              </div>
                              <div className='relative overflow-hidden rounded-xl border border-[var(--gray-3)] bg-surface'>
                                <div
                                  className='h-full w-full overflow-x-auto overflow-y-hidden'
                                  ref={poScrollContainerRef}
                                  onScroll={updatePoScrollEdges}
                                >
                                  <LineItemTable
                                    agentData={agentData}
                                    atEnd={poAtEnd}
                                    currentScoreWidth={0}
                                    dynamicColumns={poDynamicColumns}
                                    dynamicWidths={poDynamicWidths}
                                    formModel={formModel}
                                    handleFieldFocus={handleFieldFocus}
                                    hasAnyScore={false}
                                    hideFooter={false}
                                    isDynamicTable={true}
                                    isReadOnly={true}
                                    lineItems={poLineItems}
                                    skeletonRows={skeletonRows}
                                    isCurrentlyProcessing={
                                      isCurrentlyProcessing
                                    }
                                    LINE_ITEM_ACTION_WIDTH={
                                      LINE_ITEM_ACTION_WIDTH
                                    }
                                  />
                                </div>
                              </div>
                            </div>
                          )}

                          {/* Invoice Line Items Section */}
                          <div
                            className={cn(
                              'space-y-2.5',
                              poLineItems.length > 0 &&
                                'border-t border-[var(--gray-3)] pt-4',
                            )}
                          >
                            <div className='flex items-center justify-between'>
                              <h4 className='flex items-center gap-1.5 text-xs font-bold tracking-tight text-[var(--gray-13)]'>
                                <Icon
                                  className='h-4 w-4 text-[var(--primary-9)]'
                                  name='tabler:file-invoice'
                                />
                                {t`Invoice Line Items`} ({lineItems.length})
                              </h4>
                            </div>
                            <div className='relative overflow-hidden rounded-xl border border-[var(--gray-3)] bg-surface'>
                              <div
                                className='h-full w-full overflow-x-auto overflow-y-hidden'
                                ref={scrollContainerRef}
                                onScroll={updateScrollEdges}
                              >
                                <LineItemTable
                                  agentData={agentData}
                                  atEnd={atEnd}
                                  currentScoreWidth={currentScoreWidth}
                                  dynamicColumns={dynamicColumns}
                                  dynamicWidths={dynamicWidths}
                                  formModel={formModel}
                                  handleAddItem={handleAddItem}
                                  handleFieldFocus={handleFieldFocus}
                                  handleLineItemChange={handleLineItemChange}
                                  handleRemoveItem={handleRemoveItem}
                                  hasAnyScore={hasAnyScore}
                                  isCurrentlyProcessing={isCurrentlyProcessing}
                                  isDynamicTable={isDynamicTable}
                                  lineItems={lineItems}
                                  skeletonRows={skeletonRows}
                                  LINE_ITEM_ACTION_WIDTH={
                                    LINE_ITEM_ACTION_WIDTH
                                  }
                                />
                              </div>
                            </div>
                          </div>
                        </div>
                      )}

                      {activeTab === 'attachments' && (
                        <div className='flex-1 overflow-y-auto p-4'>
                          {isCurrentlyProcessing ? (
                            <div className='flex h-48 flex-col items-center justify-center text-center'>
                              <Icon
                                className='mb-2 size-8 animate-spin text-[var(--primary-9)]'
                                name='tabler:loader-2'
                              />
                              <p className='text-xs font-semibold text-[var(--gray-10)]'>
                                {t`Loading Attachments...`}
                              </p>
                            </div>
                          ) : (
                            <Attachments
                              enabled={true}
                              formModel={formModel}
                              instanceId={resolvedInstanceId}
                              processId={processId}
                              selectedItem={selectedItem}
                              transactionId={transactionId}
                              workflowId={workflowId}
                              initialData={
                                attachmentData ||
                                selectedItem?.attachments ||
                                []
                              }
                              repositoryId={
                                repositoryId || selectedItem?.repositoryId
                              }
                              onSelect={(file) =>
                                selectedFile?.id === file.id
                                  ? (setIsViewerLoading(true),
                                    setTimeout(
                                      () => setIsViewerLoading(false),
                                      500,
                                    ))
                                  : (() => {
                                      userPickedFileRef.current = true
                                      setSelectedFile(file)
                                    })()
                              }
                            />
                          )}
                        </div>
                      )}

                      {activeTab === 'comments' && (
                        <div className='flex min-h-0 flex-1 flex-col pt-4 pb-0'>
                          {isCurrentlyProcessing ? (
                            <div className='flex h-48 flex-col items-center justify-center text-center'>
                              <Icon
                                className='mb-2 size-8 animate-spin text-[var(--primary-9)]'
                                name='tabler:loader-2'
                              />
                              <p className='text-xs font-semibold text-[var(--gray-10)]'>
                                {t`Loading Comments...`}
                              </p>
                            </div>
                          ) : (
                            <Comments
                              attachments={selectedItem?.attachments || []}
                              comments={commentsData}
                              enabled={true}
                              instanceId={resolvedInstanceId}
                              isLoading={isLoadingComments}
                              processId={processId}
                              refetch={refetchComments}
                              repositoryId={repositoryId}
                              transactionId={transactionId}
                              workflowId={workflowId}
                            />
                          )}
                        </div>
                      )}

                      {activeTab === 'history' && (
                        <div className='flex-1 overflow-y-auto p-4'>
                          {isCurrentlyProcessing ? (
                            <div className='flex h-48 flex-col items-center justify-center text-center'>
                              <Icon
                                className='mb-2 size-8 animate-spin text-[var(--primary-9)]'
                                name='tabler:loader-2'
                              />
                              <p className='text-xs font-semibold text-[var(--gray-10)]'>
                                {t`Loading History...`}
                              </p>
                            </div>
                          ) : (
                            <History
                              enabled={true}
                              isCompleted={isRequestCompleted}
                              processId={processId}
                              workflowId={workflowId}
                              instanceId={
                                selectedItem?.workflowInstanceId ||
                                selectedItem?.instanceId ||
                                processId
                              }
                            />
                          )}
                        </div>
                      )}
                    </>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

export default Overview
