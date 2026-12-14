import { useLingui } from '@lingui/react/macro'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AnimatePresence, motion } from 'motion/react'
import React from 'react'
import type { ButtonColor } from '@/components/base/button/types'
import type { SubProcessRow } from '@/features/sub-workflow'
import type { StageTrailItem } from '@/pages/requests/utils/workflow.utils'
import { getUserListQueryOptions } from '@/api/userQueries'
import { getLicenseSummary } from '@/api/v6/license'
import {
  listInstanceShares,
  revokeInstanceShare,
  shareErrorMessage,
  updateInstanceShare,
} from '@/api/v6/shareAccess'
import Badge from '@/components/base/Badge'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import Icon from '@/components/base/icon/Icon'
import Indicator from '@/components/base/Indicator'
import InputCheckbox from '@/components/base/inputs/InputCheckbox'
import OverlayHeaderWrapper from '@/components/base/overlay/OverlayHeaderWrapper'
import showToast from '@/components/base/toast/showToast'
import Tooltip from '@/components/base/Tooltip'
import AiBrandIcon from '@/components/common/AiBrandIcon'
import SharePeopleList, {
  type SharePerson,
} from '@/components/common/share/SharePeopleList'
import {
  classifyRecipient,
  defaultGuestExpiry,
  expiryToIso,
  isExternalUserRecord,
  isoToDateInput,
} from '@/components/common/share/shareRecipients'
import useIsGuestShare from '@/hooks/useIsGuestShare'
// import InputSelect from '@/components/base/inputs/InputSelect'
import TruncatedExpandText from '@/pages/requests/components/request/components/generic-overview/TruncatedExpandText'
import requestStore from '@/pages/requests/stores/useRequestStore'
import {
  localizeRequestListTab,
  localizeRequestStatus,
} from '@/pages/requests/utils/localizeRequestUi'
import authUserStore from '@/stores/authUserStore'
import cn from '@/utils/cn'
import { parseInsightText } from '@/utils/parseInsightText'
import { isAdminRole } from '@/utils/sessionPermissions'
import { parseUtcDate } from '@/utils/utcDate'
import { isAmountStillLoading } from './headerAmounts'
import StageTrail from './StageTrail'

interface HeaderProps {
  isLoading: boolean
  raisedAt: any
  requestNo: string
  rightView: 'overview' | 'history' | 'attachments' | 'comments' | 'subProcess'
  actions?: any[]
  activeAction?: string | null
  agentData?: any
  approveLoading?: boolean
  assigneeLabel?: string
  attachmentCount?: number
  /** Budget read from the linked master form (generic requests). */
  budget?: string | null
  commentsCount?: number
  currency?: string
  enableAIInsights?: boolean
  /** Extra buttons shown before the step actions (e.g. Initiate sub-workflow). */
  extraActions?: React.ReactNode
  hideActions?: boolean
  /** Hide the Share button (request shared with this user as View only). */
  hideShare?: boolean
  isEditing?: boolean
  isFourthItem?: boolean
  isProcessing?: boolean
  lastActionAt?: any
  /** Link back to the parent request when this request is a sub-process. */
  parentLink?: React.ReactNode
  percent?: number
  poNumber?: string
  poValue?: string | number
  raisedBy?: any
  selectedItem?: any
  /** Workflow instance of this request: used to list, change and remove its shares. */
  shareInstanceId?: string
  showApprove?: boolean
  /** Generic (non-Accounts-Payable) requests: show only the ticket number
   * and action buttons — no PO/currency badges, status pill, AI Insights,
   * or Share, all of which are AP-specific or not yet wired for a generic
   * workflow instance. */
  simple?: boolean
  stage?: any
  /** When the request reached its current step (transactionCreatedAt). */
  stageSince?: string
  /** Compact previous / current / next workflow steps (generic requests). */
  stageTrail?: StageTrailItem[]
  status?: string
  /** Sub Process tab count; the tab is hidden while undefined. */
  subProcessCount?: number
  /** Sub-tickets started by this request, listed beside the current stage. */
  subProcesses?: SubProcessRow[]
  ticketUserId?: string
  totalAmount?: string
  /** Workflow AI insight for the step this request is on (summary + next action). Shown without a score. */
  workflowInsight?: null | {
    nextAction?: null | string
    summary?: null | string
  }
  setRightView: (
    view: 'overview' | 'history' | 'attachments' | 'comments' | 'subProcess',
  ) => void
  onApprove?: (action: string) => void
  onBack?: () => void
  onManualCorrection?: () => void
  onNext?: () => void
  onPrev?: () => void
  onShare?: (
    shares: {
      action: number
      addToUserList?: boolean
      email: string
      expiresAtUtc?: string
    }[],
    message: string,
  ) => Promise<boolean>
}

const AI_RING_RADIUS = 14
const AI_RING_CIRCUMFERENCE = 2 * Math.PI * AI_RING_RADIUS

/**
 * AI Insights trigger: a compact confidence gauge (score ring + number) with
 * the AI mark, instead of a labelled button.
 */
const AiInsightsTrigger = ({
  active,
  processing,
  score,
  onClick,
}: {
  active: boolean
  processing?: boolean
  score?: number | string
  onClick: () => void
}) => {
  const { t } = useLingui()
  const hasScore =
    score !== undefined && score !== null && Number.isFinite(Number(score))
  const value = hasScore
    ? Math.max(0, Math.min(100, Math.round(Number(score))))
    : 0
  const tone =
    value >= 90
      ? 'stroke-[var(--green-9)] text-[var(--green-11)]'
      : value >= 60
        ? 'stroke-[var(--orange-9)] text-[var(--orange-11)]'
        : 'stroke-[var(--red-9)] text-[var(--red-11)]'
  const label = hasScore
    ? t`AI Insights · ${value}% confidence`
    : t`AI Insights`

  return (
    <Tooltip content={label} position='bottom'>
      <button
        aria-expanded={active}
        aria-label={label}
        type='button'
        className={cn(
          'animate-in fade-in zoom-in-95 relative inline-flex size-[34px] shrink-0 cursor-pointer items-center justify-center rounded-full transition-all duration-200 hover:bg-[var(--gray-2)] active:scale-95',
          active && 'bg-[var(--primary-2)] ring-2 ring-[var(--primary-6)]',
          processing && 'pointer-events-none opacity-70',
        )}
        onClick={onClick}
      >
        <svg
          viewBox='0 0 34 34'
          aria-hidden
          className={cn(
            'absolute inset-0 -rotate-90',
            processing && 'animate-spin',
          )}
        >
          <circle
            className='fill-none stroke-[var(--gray-4)]'
            cx='17'
            cy='17'
            r={AI_RING_RADIUS}
            strokeWidth='2.5'
          />
          <circle
            cx='17'
            cy='17'
            r={AI_RING_RADIUS}
            strokeDasharray={AI_RING_CIRCUMFERENCE}
            strokeLinecap='round'
            strokeWidth='2.5'
            className={cn(
              'fill-none transition-[stroke-dashoffset] duration-700 ease-out',
              hasScore ? tone : 'stroke-[var(--primary-9)]',
            )}
            strokeDashoffset={
              AI_RING_CIRCUMFERENCE *
              (1 - (hasScore ? value : processing ? 25 : 0) / 100)
            }
          />
        </svg>
        {hasScore ? (
          <span
            className={cn(
              'relative text-[10px] leading-none font-bold tabular-nums',
              tone,
            )}
          >
            {value}
          </span>
        ) : (
          <AiBrandIcon className='relative size-[15px]' />
        )}
        {hasScore ? (
          <span className='absolute -top-1 -right-1 flex size-4 items-center justify-center rounded-full bg-surface shadow-sm ring-1 ring-[var(--gray-3)]'>
            <AiBrandIcon className='size-[10px]' />
          </span>
        ) : null}
      </button>
    </Tooltip>
  )
}

/** Negative review actions (Reject, Disqualify) share the red styling. */
const isRejectLikeAction = (label: string) =>
  label.includes('reject') || label.includes('disqualif')

const ACTION_BORDER_CLASS: Record<ButtonColor, string> = {
  gray: 'border-gray-4 hover:border-gray-6 shadow-sm hover:shadow-md transition-shadow',
  green:
    'border-green-4 hover:border-green-6 shadow-sm hover:shadow-md transition-shadow',
  orange:
    'border-orange-4 hover:border-orange-6 shadow-sm hover:shadow-md transition-shadow',
  primary:
    'border-primary-4 hover:border-primary-6 shadow-sm hover:shadow-md transition-shadow',
  red: 'border-red-4 hover:border-red-6 shadow-sm hover:shadow-md transition-shadow',
  secondary:
    'border-secondary-4 hover:border-secondary-6 shadow-sm hover:shadow-md transition-shadow',
}

/**
 * Review button color: the color set on the workflow connection wins;
 * otherwise Approve is green, Reject / Disqualify red, the rest primary.
 */
const resolveActionColor = (action: any): ButtonColor => {
  const explicit = String(action?.color || '').toLowerCase()
  if (explicit in ACTION_BORDER_CLASS) return explicit as ButtonColor
  const label = String(action?.label || '').toLowerCase()
  if (label.includes('approve')) return 'green'
  if (isRejectLikeAction(label)) return 'red'
  return 'primary'
}

// Generates a consistent color from a string (name/email)
const getAvatarColor = (_str?: string) => {
  return 'bg-[var(--primary-3)] text-[var(--primary-9)] font-semibold'
}

const getInitials = (user: any): string => {
  const first = user.firstName || user.FirstName || ''
  const last = user.lastName || user.LastName || ''
  if (first && last) return `${first[0]}${last[0]}`.toUpperCase()
  const name =
    user.name ||
    user.value ||
    user.loginName ||
    user.displayName ||
    user.email ||
    ''
  const parts = name.trim().split(' ')
  if (parts.length >= 2)
    return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase()
  return name.slice(0, 2).toUpperCase()
}

const getDisplayName = (user: any): string => {
  if (typeof user === 'string') return user
  const first = user.firstName || user.FirstName || ''
  const last = user.lastName || user.LastName || ''
  if (first && last) return `${first} ${last}`
  return (
    user.name ||
    user.value ||
    user.loginName ||
    user.displayName ||
    user.email ||
    'Unknown'
  )
}

const getEmail = (user: any): string =>
  user.email || user.Email || user.loginName || ''

const formatElapsedTime = (startDateStr?: string | number | Date) => {
  if (!startDateStr) return ''
  // Bare ISO datetimes from the API are UTC without a Z/offset — parse as
  // UTC first, otherwise the browser reads them as local time and the
  // elapsed value is off by the local UTC offset.
  const parsed = parseUtcDate(startDateStr)
  if (!parsed) return ''
  const start = parsed.getTime()
  const now = new Date().getTime()
  const diffMs = Math.max(0, now - start)

  const diffMins = Math.floor(diffMs / (1000 * 60))
  const diffHours = Math.floor(diffMins / 60)
  const diffDays = Math.floor(diffHours / 24)

  if (diffDays > 0) {
    const remHours = diffHours % 24
    return `${diffDays}d ${remHours}h running`
  }
  if (diffHours > 0) {
    const remMins = diffMins % 60
    return `${diffHours}h ${remMins}m running`
  }
  if (diffMins > 0) {
    return `${diffMins}m running`
  }
  return 'Just now'
}

const formatRaisedDate = (dateStr?: string | number | Date) => {
  if (!dateStr) return ''
  const d = parseUtcDate(dateStr)
  if (!d) return String(dateStr)
  return d.toLocaleDateString(undefined, {
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    month: 'short',
    year: 'numeric',
  })
}

const Header: React.FC<HeaderProps> = ({
  actions: actionsProp,
  activeAction,
  agentData,
  approveLoading,
  assigneeLabel,
  attachmentCount = 0,
  budget,
  commentsCount = 0,
  currency,
  enableAIInsights = true,
  extraActions,
  hideActions = false,
  hideShare = false,
  isEditing = false,
  isFourthItem,
  isLoading: _isLoading,
  isProcessing = false,
  lastActionAt,
  parentLink,
  percent,
  poNumber,
  poValue,
  raisedAt,
  raisedBy,
  requestNo,
  rightView,
  selectedItem,
  shareInstanceId,
  showApprove: _showApprove,
  simple = false,
  stage,
  stageSince,
  stageTrail = [],
  status = 'Pending Review',
  subProcessCount,
  subProcesses,
  ticketUserId,
  totalAmount,
  workflowInsight,
  setRightView,
  onApprove,
  onBack,
  onManualCorrection: _onManualCorrection,
  onNext,
  onPrev,
  onShare,
}) => {
  const { i18n, t } = useLingui()
  const isGuestShare = useIsGuestShare()
  const queryClient = useQueryClient()
  const requestListTab = requestStore((state) => state.requestListTab)
  // Read-only views (e.g. a request opened from a report) show no review
  // actions.
  const actions = hideActions ? [] : actionsProp

  // List tab this request was opened from (Inbox / Sent / Approved …).
  const listTabBadge = (
    <Badge
      color={
        requestListTab === 'Sent'
          ? 'orange'
          : requestListTab === 'Closed'
            ? 'green'
            : 'blue'
      }
      label={
        requestListTab ? localizeRequestListTab(i18n, requestListTab) : t`Inbox`
      }
    />
  )
  const [showAIInsights, setShowAIInsights] = React.useState(false)
  const [showStageInfo, setShowStageInfo] = React.useState(false)
  const stageInfoTimeoutRef = React.useRef<NodeJS.Timeout | null>(null)
  const stageInfoRef = React.useRef<HTMLDivElement>(null)

  const handleStageInfoMouseEnter = () => {
    if (stageInfoTimeoutRef.current) {
      clearTimeout(stageInfoTimeoutRef.current)
      stageInfoTimeoutRef.current = null
    }
    setShowStageInfo(true)
  }

  const handleStageInfoMouseLeave = () => {
    stageInfoTimeoutRef.current = setTimeout(() => {
      setShowStageInfo(false)
    }, 250)
  }

  React.useEffect(() => {
    return () => {
      if (stageInfoTimeoutRef.current) {
        clearTimeout(stageInfoTimeoutRef.current)
      }
    }
  }, [])

  React.useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (
        stageInfoRef.current &&
        !stageInfoRef.current.contains(event.target as Node)
      ) {
        setShowStageInfo(false)
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [])

  const [localActiveAction, setLocalActiveAction] = React.useState<
    string | null
  >(null)

  React.useEffect(() => {
    if (!approveLoading) {
      setLocalActiveAction(null)
    }
  }, [approveLoading])

  const effectiveActiveAction = activeAction ?? localActiveAction

  const raisedByDisplay =
    typeof raisedBy === 'object' && raisedBy
      ? getDisplayName(raisedBy)
      : raisedBy
        ? String(raisedBy)
        : null

  const duplicateStatus = String(
    agentData?.duplicate_check?.status ||
      agentData?.duplicateCheck?.status ||
      selectedItem?.duplicateStatus ||
      '',
  ).toUpperCase()

  const isDuplicate =
    Boolean(selectedItem?.isDuplicateInvoice) ||
    Boolean(selectedItem?.is_duplicate_invoice) ||
    Boolean(agentData?.is_duplicate_invoice) ||
    Boolean(agentData?.isDuplicateInvoice) ||
    duplicateStatus === 'DUPLICATE' ||
    duplicateStatus === 'DUPLICATED' ||
    duplicateStatus === 'DETECTED'

  // The status can itself read "Duplicate"; the duplicate badge already says
  // so, so the status badge is skipped to avoid showing it twice.
  const statusRepeatsDuplicate =
    isDuplicate && /^duplicate/i.test(String(status || '').trim())

  const duplicateMessage =
    agentData?.duplicate_check?.message ||
    agentData?.duplicateCheck?.message ||
    selectedItem?.duplicateMessage ||
    ''

  const backOrder =
    agentData?.back_order ||
    agentData?.backorder ||
    selectedItem?.back_order ||
    selectedItem?.backorder

  const isBackOrder =
    Boolean(isFourthItem) ||
    backOrder?.detected === true ||
    String(backOrder?.status || '').toUpperCase() === 'DETECTED' ||
    String(agentData?.back_order_detection?.status || '').toUpperCase() ===
      'DETECTED' ||
    String(agentData?.backOrderDetection?.status || '').toUpperCase() ===
      'DETECTED' ||
    Boolean(selectedItem?.isBackOrder) ||
    Boolean(selectedItem?.backOrderDetected)

  const backOrderMessage =
    backOrder?.recommendation ||
    (backOrder?.missing_qty_by_item?.length
      ? `${backOrder.missing_qty_by_item.length} item(s) affected`
      : '')

  const [showShare, setShowShare] = React.useState(false)
  const [shareSearch, setShareSearch] = React.useState('')
  const [shareMessage, setShareMessage] = React.useState('')
  const [isSharing, setIsSharing] = React.useState(false)
  const [sharedUsers, setSharedUsers] = React.useState<Set<string>>(new Set())
  const [globalShareRole, setGlobalShareRole] = React.useState<{
    id: string
    name: string
  }>({ id: 'View', name: 'View' })
  const [showRoleDropdown, setShowRoleDropdown] = React.useState(false)
  const [openUserDropdown, setOpenUserDropdown] = React.useState<string | null>(
    null,
  )
  const [sendNotification, setSendNotification] = React.useState(true)
  const [notifyAccessed, setNotifyAccessed] = React.useState(false)
  const [selectedUsersToShare, setSelectedUsersToShare] = React.useState<
    Record<string, { permission: string; user: any }>
  >({})
  const containerRef = React.useRef<HTMLDivElement>(null)
  const shareRef = React.useRef<HTMLDivElement>(null)

  // Fetch users from API
  const { data: rawUsers = [], isLoading: usersLoading } = useQuery(
    getUserListQueryOptions(),
  )

  const users = React.useMemo(() => {
    if (!shareSearch) {
      return (rawUsers as any[]).filter((user) => {
        const id = String(
          user.userId || user.id || user.value || user.loginName,
        )
        const isShared = sharedUsers.has(id)
        const isOwner =
          ticketUserId &&
          (String(user.userId) === String(ticketUserId) ||
            String(user.id) === String(ticketUserId.toLowerCase()) ||
            String(user.value) === String(ticketUserId) ||
            String(user.loginName) === String(ticketUserId))
        return isOwner || isShared
      })
    }
    return (rawUsers as any[]).filter((u) => {
      if (isExternalUserRecord(u)) return false
      const name = getDisplayName(u).toLowerCase()
      const email = getEmail(u).toLowerCase()
      const q = shareSearch.toLowerCase()
      return name.includes(q) || email.includes(q)
    })
  }, [rawUsers, shareSearch, sharedUsers, ticketUserId])

  const shareRoleOptions = React.useMemo(() => {
    return [
      { id: 'View', name: t`View only` },
      { id: 'Manage', name: t`Can act` },
    ]
  }, [t])

  // People with access: the owner, people already shared with (from the API) and people just chosen.
  const myEmail = authUserStore((state) => state.session?.email)
  const myRole = authUserStore((state) => state.session?.role)
  const canAddUsers = isAdminRole(myRole)
  const [pendingMeta, setPendingMeta] = React.useState<
    Record<string, { addToUserList?: boolean; expiresAt?: string }>
  >({})

  const { data: existingShares = [] } = useQuery({
    enabled: showShare && Boolean(shareInstanceId),
    queryKey: ['request-shares', shareInstanceId],
    staleTime: 0,
    queryFn: () => listInstanceShares(String(shareInstanceId)),
  })

  const memberEmails = React.useMemo(
    () =>
      new Set(
        (rawUsers as any[])
          .filter((u) => !isExternalUserRecord(u))
          .map((u) => getEmail(u).toLowerCase()),
      ),
    [rawUsers],
  )
  const externalEmails = React.useMemo(
    () =>
      new Set(
        (rawUsers as any[])
          .filter((u) => isExternalUserRecord(u))
          .map((u) => getEmail(u).toLowerCase()),
      ),
    [rawUsers],
  )

  const hasPendingNewUser = Object.values(selectedUsersToShare).some(
    ({ user }) =>
      classifyRecipient(getEmail(user), memberEmails, externalEmails) ===
      'new-user',
  )
  const { data: licences } = useQuery({
    enabled: showShare && canAddUsers && hasPendingNewUser,
    queryKey: ['license-summary', 'share'],
    staleTime: 60 * 1000,
    queryFn: async () => {
      const response = await getLicenseSummary()
      if (!response.data || response.data.usersLimit <= 0) return null
      return {
        available: Math.max(
          0,
          response.data.usersLimit - response.data.usersCount,
        ),
        total: response.data.usersLimit,
      }
    },
  })

  const [busyShareIds, setBusyShareIds] = React.useState<string[]>([])
  const sharePeople = React.useMemo<SharePerson[]>(() => {
    const people: SharePerson[] = []
    const seen = new Set<string>()
    const me = (myEmail || '').toLowerCase()

    // Owner first.
    const owner = (rawUsers as any[]).find(
      (user) =>
        ticketUserId &&
        (String(user.userId) === String(ticketUserId) ||
          String(user.id) === String(ticketUserId).toLowerCase() ||
          String(user.value) === String(ticketUserId) ||
          String(user.loginName) === String(ticketUserId)),
    )
    if (owner) {
      const email = getEmail(owner)
      seen.add(email.toLowerCase())
      people.push({
        email,
        key: `owner:${email.toLowerCase()}`,
        kind: 'owner',
        name: getDisplayName(owner),
        role: 'Manage',
        you: email.toLowerCase() === me,
      })
    }

    // People already shared with.
    existingShares.forEach((share) => {
      const email = share.recipientEmail
      const lower = email.toLowerCase()
      if (seen.has(lower)) return
      seen.add(lower)
      const known = (rawUsers as any[]).find(
        (user) => getEmail(user).toLowerCase() === lower,
      )
      // Already shared with: anyone outside the user list is an external guest.
      const kind: 'guest' | 'member' = memberEmails.has(lower)
        ? 'member'
        : 'guest'
      people.push({
        busy: busyShareIds.includes(share.shareId),
        email,
        expiresAt: isoToDateInput(share.expiresAtUtc),
        key: `share:${share.shareId}`,
        kind,
        name: known ? getDisplayName(known) : email.split('@')[0],
        readOnly: !share.canManage,
        role: share.action === 0 ? 'View' : 'Manage',
      })
    })

    // People just chosen (not shared yet).
    Object.entries(selectedUsersToShare).forEach(([id, entry]) => {
      const email = getEmail(entry.user)
      const lower = email.toLowerCase()
      if (!email || seen.has(lower)) return
      seen.add(lower)
      const kind = classifyRecipient(email, memberEmails, externalEmails)
      people.push({
        addToUserList: pendingMeta[id]?.addToUserList,
        email,
        expiresAt: pendingMeta[id]?.expiresAt || defaultGuestExpiry(),
        key: `pending:${id}`,
        kind,
        name:
          kind === 'member' ? getDisplayName(entry.user) : email.split('@')[0],
        pending: true,
        role: entry.permission || globalShareRole.id,
      })
    })

    return people
  }, [
    busyShareIds,
    existingShares,
    globalShareRole.id,
    memberEmails,
    myEmail,
    pendingMeta,
    rawUsers,
    selectedUsersToShare,
    ticketUserId,
  ])

  const withBusy = async (shareId: string, task: () => Promise<unknown>) => {
    setBusyShareIds((prev) => [...prev, shareId])
    try {
      await task()
    } finally {
      setBusyShareIds((prev) => prev.filter((id) => id !== shareId))
    }
  }
  const sharesKey = ['request-shares', shareInstanceId]
  /** Show the change at once; refetch only if the API call fails. */
  const patchShares = (
    shareId: string,
    patch: Partial<(typeof existingShares)[number]> | null,
  ) =>
    queryClient.setQueryData<typeof existingShares>(sharesKey, (old = []) =>
      patch
        ? old.map((share) =>
            share.shareId === shareId ? { ...share, ...patch } : share,
          )
        : old.filter((share) => share.shareId !== shareId),
    )

  const handleShareRoleChange = async (key: string, role: string) => {
    if (key.startsWith('pending:')) {
      const id = key.slice('pending:'.length)
      setSelectedUsersToShare((prev) =>
        prev[id] ? { ...prev, [id]: { ...prev[id], permission: role } } : prev,
      )
      return
    }
    const shareId = key.slice('share:'.length)
    if (!shareInstanceId) return
    patchShares(shareId, { action: role === 'View' ? 0 : 1 })
    try {
      await withBusy(shareId, () =>
        updateInstanceShare(shareInstanceId, shareId, {
          action: role === 'View' ? 0 : 1,
        }),
      )
      queryClient.invalidateQueries({ queryKey: ['inbox'] })
      showToast({ message: t`Access updated`, variant: 'success' })
    } catch (error) {
      queryClient.invalidateQueries({ queryKey: sharesKey })
      showToast({
        message: shareErrorMessage(error, t`Failed to update access`),
        variant: 'error',
      })
    }
  }

  const handleShareExpiryChange = async (key: string, value: string) => {
    if (key.startsWith('pending:')) {
      const id = key.slice('pending:'.length)
      setPendingMeta((prev) => ({
        ...prev,
        [id]: { ...prev[id], expiresAt: value },
      }))
      return
    }
    const shareId = key.slice('share:'.length)
    const expiresAtUtc = expiryToIso(value)
    if (!shareInstanceId || !expiresAtUtc) return
    patchShares(shareId, { expiresAtUtc })
    try {
      await withBusy(shareId, () =>
        updateInstanceShare(shareInstanceId, shareId, { expiresAtUtc }),
      )
      showToast({ message: t`Expiry date updated`, variant: 'success' })
    } catch (error) {
      queryClient.invalidateQueries({ queryKey: sharesKey })
      showToast({
        message: shareErrorMessage(error, t`Failed to update the expiry date`),
        variant: 'error',
      })
    }
  }

  const handleShareRemove = async (key: string) => {
    if (key.startsWith('pending:')) {
      const id = key.slice('pending:'.length)
      setSelectedUsersToShare((prev) => {
        const next = { ...prev }
        delete next[id]
        return next
      })
      return
    }
    const shareId = key.slice('share:'.length)
    if (!shareInstanceId) return
    patchShares(shareId, null)
    try {
      await withBusy(shareId, () =>
        revokeInstanceShare(shareInstanceId, shareId),
      )
      queryClient.invalidateQueries({ queryKey: ['inbox'] })
      showToast({ message: t`Access removed`, variant: 'success' })
    } catch (error) {
      queryClient.invalidateQueries({ queryKey: sharesKey })
      showToast({
        message: shareErrorMessage(error, t`Failed to remove access`),
        variant: 'error',
      })
    }
  }

  const getProgressStyles = (pct: number) => {
    if (pct < 100) {
      return {
        badge: 'border-[var(--orange-9)] bg-[var(--orange-9)] text-white',
        bullet: 'bg-white',
        fill: 'bg-white/20',
        icon: 'text-white',
        text: 'text-white',
      }
    }
    return {
      badge: 'border-[var(--green-9)] bg-[var(--green-9)] text-white',
      bullet: 'bg-white',
      fill: 'bg-white/20',
      icon: 'text-white',
      text: 'text-white',
    }
  }

  // Close AI Insights on outside click
  React.useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setShowAIInsights(false)
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [])

  // Close Share on outside click
  React.useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as HTMLElement
      if (
        shareRef.current &&
        !shareRef.current.contains(target) &&
        !target.closest('.mantine-Combobox-dropdown') &&
        !target.closest('.mantine-Popover-dropdown') &&
        !target.closest('[class*="combobox"]') &&
        !target.closest('[class*="dropdown"]')
      ) {
        setShowShare(false)
        setSelectedUsersToShare({})
        setShareSearch('')
        setShareMessage('')
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [])

  const handleToggleSelectUser = (user: any) => {
    const id = String(user.id || user.value || user.loginName)
    setSelectedUsersToShare((prev) => {
      const next = { ...prev }
      if (next[id]) {
        delete next[id]
      } else {
        next[id] = { permission: globalShareRole.id, user }
      }
      return next
    })
    setShareSearch('')
  }

  // const handlePermissionChange = (id: string, permission: 'View' | 'Verify' | 'Approve' | 'Paid') => {
  //   setSelectedUsersToShare((prev) => {
  //     const next = { ...prev }
  //     if (next[id]) {
  //       next[id] = { ...next[id], permission }
  //     }
  //     return next
  //   })
  // }

  const pendingShareCount = Object.keys(selectedUsersToShare).length
  const shareButtonLabel =
    pendingShareCount === 0
      ? t`Share`
      : pendingShareCount === 1
        ? t`Share with 1 person`
        : t`Share with ${pendingShareCount} people`

  const handleBulkShare = async () => {
    const isEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(shareSearch)
    const selectedCount = Object.keys(selectedUsersToShare).length
    if (selectedCount === 0 && !isEmail) return

    const shares: {
      action: number
      addToUserList?: boolean
      email: string
      expiresAtUtc?: string
    }[] = []
    Object.entries(selectedUsersToShare).forEach(
      ([id, { permission, user }]) => {
        const email = getEmail(user)
        if (email) {
          const kind = classifyRecipient(email, memberEmails, externalEmails)
          shares.push({
            action: (permission || globalShareRole.id) === 'View' ? 0 : 1,
            addToUserList:
              kind === 'new-user' &&
              canAddUsers &&
              pendingMeta[id]?.addToUserList
                ? true
                : undefined,
            email,
            expiresAtUtc: expiryToIso(
              pendingMeta[id]?.expiresAt || defaultGuestExpiry(),
            ),
          })
        }
      },
    )
    if (isEmail) {
      shares.push({
        action: globalShareRole.id === 'View' ? 0 : 1,
        email: shareSearch,
      })
    }

    if (onShare) {
      setIsSharing(true)
      const success = await onShare(shares, shareMessage)
      setIsSharing(false)

      if (success) {
        setSharedUsers((prev) => {
          const next = new Set(prev)
          Object.keys(selectedUsersToShare).forEach((id) => next.add(id))
          if (selectedCount === 0 && isEmail) next.add(shareSearch)
          return next
        })
        setSelectedUsersToShare({})
        setPendingMeta({})
        setShowShare(false)
        setShareSearch('')
        setShareMessage('')

        queryClient.invalidateQueries({ queryKey: ['user-list'] })
        queryClient.invalidateQueries({ queryKey: ['inbox'] })
        queryClient.invalidateQueries({
          queryKey: ['request-shares', shareInstanceId],
        })
      }
    } else {
      // Fallback
      setSharedUsers((prev) => {
        const next = new Set(prev)
        Object.keys(selectedUsersToShare).forEach((id) => {
          next.add(id)
        })
        if (selectedCount === 0 && isEmail) {
          next.add(shareSearch)
        }
        return next
      })

      setSelectedUsersToShare({})
      setShowShare(false)
      setShareSearch('')
      setShareMessage('')

      queryClient.invalidateQueries({ queryKey: ['user-list'] })
      queryClient.invalidateQueries({ queryKey: ['inbox'] })

      showToast({
        message: t`Request shared successfully`,
        variant: 'success',
      })
    }
  }

  const insightContent =
    agentData?.reason ||
    agentData?.summary ||
    agentData?.['Extracted Invoice JSON']?.reason ||
    agentData?.['Extracted Invoice JSON']?.summary ||
    agentData?.decision_reason ||
    agentData?.po_matching?.reason ||
    agentData?.po_matching?.summary ||
    agentData?.message ||
    (agentData?.decision ? `Decision: ${agentData.decision}` : '') ||
    ''

  const renderHighlightedContent = (text: string) => {
    if (!text) return null
    const parts = text.split(
      /(\d+%|Approved|Partially Approved|Partially Matched|Matched|Discrepancy|Aligned|Threshold|Not Matched)/gi,
    )
    return parts.map((part, i) => {
      const lower = part.toLowerCase()
      const itemKey = `${part}-${i}`
      if (/\d+%/.test(part))
        return (
          <span className='font-bold text-[var(--primary-9)]' key={itemKey}>
            {part}
          </span>
        )
      if (lower === 'approved' || lower === 'matched' || lower === 'aligned')
        return (
          <span className='font-bold text-[var(--green-9)]' key={itemKey}>
            {part}
          </span>
        )
      if (
        lower === 'partially approved' ||
        lower === 'partially matched' ||
        lower === 'threshold'
      )
        return (
          <span className='font-bold text-[var(--orange-9)]' key={itemKey}>
            {part}
          </span>
        )
      if (lower === 'discrepancy' || lower === 'not matched')
        return (
          <span className='font-bold text-[var(--red-9)]' key={itemKey}>
            {part}
          </span>
        )
      return part
    })
  }

  const renderStageInfoGroup = () => {
    if (!stage && !assigneeLabel && !requestNo) return null

    const assigneeDisplay = assigneeLabel
      ? assigneeLabel.replace(/^Pending with\s*/i, '').trim()
      : ''

    return (
      <div
        className='relative inline-flex shrink-0 items-center'
        ref={stageInfoRef}
        onMouseEnter={handleStageInfoMouseEnter}
        onMouseLeave={handleStageInfoMouseLeave}
      >
        <Tooltip
          content={t`Request & Stage Details`}
          disabled={showStageInfo}
          position='bottom'
        >
          <IconButton
            color={showStageInfo ? 'primary' : 'gray'}
            icon='tabler:info-circle'
            size='sm'
            variant={showStageInfo ? 'subtle' : 'ghost'}
            className={cn(
              'size-7 shrink-0 cursor-pointer transition-all hover:bg-surface',
              showStageInfo
                ? 'bg-[var(--primary-2)] text-[var(--primary-10)] shadow-xs ring-1 ring-[var(--primary-5)]'
                : 'text-[var(--gray-11)] hover:text-[var(--gray-13)]',
            )}
            onClick={(e) => {
              e.stopPropagation()
              setShowStageInfo((prev) => !prev)
            }}
          />
        </Tooltip>

        <AnimatePresence>
          {showStageInfo && (
            <motion.div
              animate={{ opacity: 1, scale: 1, y: 0 }}
              className='absolute top-full left-0 z-[100] mt-2.5 w-[380px] max-w-[calc(100vw-2rem)] rounded-xl border border-[var(--gray-3)] bg-surface/98 p-4 shadow-2xl backdrop-blur-md sm:w-[420px]'
              exit={{ opacity: 0, scale: 0.95, y: 6 }}
              initial={{ opacity: 0, scale: 0.95, y: 6 }}
              transition={{ duration: 0.18, ease: 'easeOut' }}
            >
              <div className='flex flex-col gap-3.5'>
                {/* Header */}
                <div className='flex items-center justify-between border-b border-[var(--gray-2)] pb-2.5'>
                  <div className='flex items-center gap-2'>
                    <div className='flex size-6 items-center justify-center rounded-full bg-[var(--primary-2)] text-[var(--primary-9)]'>
                      <Icon className='size-3.5' name='tabler:info-circle' />
                    </div>
                    <span className='text-[13px] font-bold tracking-tight text-[var(--gray-13)]'>
                      {t`Request & Stage Details`}
                    </span>
                  </div>
                  <button
                    aria-label={t`Close`}
                    className='flex shrink-0 cursor-pointer items-center justify-center rounded-md p-1 text-[var(--gray-8)] transition-all hover:bg-[var(--gray-2)] hover:text-[var(--gray-12)] active:scale-95'
                    type='button'
                    onClick={(e) => {
                      e.stopPropagation()
                      setShowStageInfo(false)
                    }}
                  >
                    <Icon className='size-3.5' name='lucide:x' />
                  </button>
                </div>

                {/* Stage & User Quick Badges */}
                <div className='grid grid-cols-2 gap-2.5'>
                  <div className='flex flex-col gap-1 rounded-lg border border-purple-2 bg-purple-1/40 p-2.5'>
                    <span className='flex items-center gap-1 text-[10px] font-semibold text-purple-9'>
                      <Icon className='size-3' name='tabler:git-branch' />
                      {t`Current Stage`}
                    </span>
                    <span
                      className='text-xs font-bold break-words text-purple-11'
                      title={String(stage || '')}
                    >
                      {stage ? String(stage) : t`Not specified`}
                    </span>
                  </div>

                  <div className='flex flex-col gap-1 rounded-lg border border-[var(--gray-3)] bg-[var(--gray-1)]/60 p-2.5'>
                    <span className='flex items-center gap-1 text-[10px] font-semibold text-[var(--gray-10)]'>
                      <Icon className='size-3' name='lucide:user' />
                      {t`Assigned User`}
                    </span>
                    <span
                      className='text-xs font-bold break-words text-[var(--gray-13)]'
                      title={assigneeDisplay || ''}
                    >
                      {assigneeDisplay || t`Unassigned`}
                    </span>
                  </div>
                </div>

                {/* Detailed Metadata Rows */}
                <div className='flex flex-col divide-y divide-[var(--gray-2)] rounded-lg border border-[var(--gray-3)] bg-surface text-xs'>
                  <div className='flex items-center justify-between px-3 py-2'>
                    <span className='text-[11px] font-medium text-[var(--gray-10)]'>
                      {t`Request Number`}
                    </span>
                    <span className='font-semibold text-[var(--gray-13)]'>
                      {requestNo || '-'}
                    </span>
                  </div>

                  {raisedByDisplay && (
                    <div className='flex items-center justify-between px-3 py-2'>
                      <span className='text-[11px] font-medium text-[var(--gray-10)]'>
                        {t`Raised By`}
                      </span>
                      <span
                        className='max-w-[220px] truncate font-semibold text-[var(--gray-13)]'
                        title={raisedByDisplay}
                      >
                        {raisedByDisplay}
                      </span>
                    </div>
                  )}

                  {raisedAt && (
                    <div className='flex items-center justify-between px-3 py-2'>
                      <span className='text-[11px] font-medium text-[var(--gray-10)]'>
                        {t`Raised On`}
                      </span>
                      <div className='flex items-center gap-1.5'>
                        <span className='font-semibold text-[var(--gray-13)]'>
                          {formatRaisedDate(raisedAt)}
                        </span>
                        {formatElapsedTime(raisedAt) && (
                          <span className='text-[10px] font-medium text-[var(--gray-10)]'>
                            ({formatElapsedTime(raisedAt)})
                          </span>
                        )}
                      </div>
                    </div>
                  )}

                  {lastActionAt && (
                    <div className='flex items-center justify-between px-3 py-2'>
                      <span className='text-[11px] font-medium text-[var(--gray-10)]'>
                        {t`Last Activity`}
                      </span>
                      <span className='font-semibold text-[var(--gray-12)]'>
                        {formatRaisedDate(lastActionAt)}
                      </span>
                    </div>
                  )}

                  {status && (
                    <div className='flex items-center justify-between px-3 py-2'>
                      <span className='text-[11px] font-medium text-[var(--gray-10)]'>
                        {t`Status`}
                      </span>
                      <span className='font-semibold text-[var(--primary-9)]'>
                        {localizeRequestStatus(i18n, status)}
                      </span>
                    </div>
                  )}

                  {isDuplicate && (
                    <div className='flex items-center justify-between px-3 py-2'>
                      <span className='text-[11px] font-medium text-[var(--gray-10)]'>
                        {t`Duplicate Check`}
                      </span>
                      <span className='flex items-center gap-1 font-semibold text-[var(--red-9)]'>
                        <Icon className='size-3.5' name='lucide:copy-check' />
                        {t`Duplicate Detected`}
                      </span>
                    </div>
                  )}

                  {isBackOrder && (
                    <div className='flex items-center justify-between px-3 py-2'>
                      <span className='text-[11px] font-medium text-[var(--gray-10)]'>
                        {t`Backorder Check`}
                      </span>
                      <span className='flex items-center gap-1 font-semibold text-[var(--orange-9)]'>
                        <Icon className='size-3.5' name='lucide:package-x' />
                        {t`Backorder Detected`}
                      </span>
                    </div>
                  )}
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    )
  }

  // One paragraph: summary and next action joined, with no line breaks.
  const workflowInsightText = [
    workflowInsight?.summary,
    workflowInsight?.nextAction,
  ]
    .map((part) => String(part ?? '').trim())
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
  const hasWorkflowInsight = Boolean(workflowInsightText)
  // General (non-AP) workflows show "AI Insights"; "Decision Details" stays for the AP agent decision.
  const insightTitle =
    !simple && insightContent ? t`Decision Details` : t`AI Insights`
  const insightPanelBody = (
    <div className='flex flex-col gap-2'>
      {insightContent ? (
        <p className='text-[13px] leading-relaxed font-medium text-[var(--gray-12)]'>
          {renderHighlightedContent(insightContent)}
        </p>
      ) : null}
      {workflowInsightText ? (
        <p className='text-[13px] leading-relaxed font-medium text-[var(--gray-12)]'>
          {parseInsightText(workflowInsightText)}
        </p>
      ) : null}
      {!insightContent && !hasWorkflowInsight ? (
        <p className='text-[13px] leading-relaxed font-medium text-[var(--gray-12)]'>
          {t`No decision details available for this request.`}
        </p>
      ) : null}
    </div>
  )

  console.log('Action value', actions)

  if (simple) {
    const rightViewTabs: {
      count: number
      icon: string
      id: 'overview' | 'history' | 'attachments' | 'comments' | 'subProcess'
      label: string
    }[] = [
      {
        count: attachmentCount,
        icon: 'tabler:paperclip',
        id: 'attachments',
        label: t`Attachments`,
      },
      {
        count: commentsCount,
        icon: 'tabler:message-circle',
        id: 'comments',
        label: t`Comments`,
      },
      { count: 0, icon: 'tabler:history', id: 'history', label: t`History` },
    ]
    if (subProcessCount !== undefined) {
      rightViewTabs.push({
        count: subProcessCount,
        icon: 'tabler:sitemap',
        id: 'subProcess',
        label: t`Sub Process`,
      })
    }

    return (
      <OverlayHeaderWrapper className='relative min-h-14 w-full min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-2 px-4 py-2 md:flex-nowrap'>
        <div className='flex max-w-full min-w-[8rem] shrink flex-nowrap items-center gap-2 sm:gap-2.5'>
          {/* Navigation & Request Group */}
          <div className='flex min-w-0 items-center gap-1 sm:gap-1.5'>
            {/* Back Icon + Previous Request Icon (tight spacing) */}
            <div className='flex shrink-0 items-center gap-0.5'>
              {/* A shared-link guest has only this request: nothing to go back to. */}
              {!isGuestShare && (
                <IconButton
                  className='-ml-1 size-7 shrink-0 cursor-pointer hover:bg-gray-2'
                  color='gray'
                  icon='tabler:arrow-left'
                  size='sm'
                  variant='ghost'
                  onClick={onBack}
                />
              )}
              {!isGuestShare && (
                <Tooltip content={t`Previous Request`} position='bottom'>
                  <IconButton
                    className='size-7 shrink-0 cursor-pointer hover:bg-surface'
                    color='gray'
                    disabled={!onPrev}
                    icon='tabler:chevron-left'
                    size='sm'
                    variant='ghost'
                    onClick={onPrev}
                  />
                </Tooltip>
              )}
            </div>

            {/* Capped width with ellipsis; hover shows the full name in place. */}
            <TruncatedExpandText
              as='h1'
              className='max-w-[12rem] text-[15px] font-semibold tracking-tight text-gray-13 sm:max-w-[8rem] xl:max-w-[10rem] 2xl:max-w-[15rem]'
              value={requestNo}
              hoverExpand
            />

            {/* Next Request Icon + Info Icon (tight spacing) */}
            <div className='flex shrink-0 items-center gap-0.5'>
              {!isGuestShare && (
                <Tooltip content={t`Next Request`} position='bottom'>
                  <IconButton
                    className='size-7 shrink-0 cursor-pointer hover:bg-surface'
                    color='gray'
                    disabled={!onNext}
                    icon='tabler:chevron-right'
                    size='sm'
                    variant='ghost'
                    onClick={onNext}
                  />
                </Tooltip>
              )}
              <span className='mx-1 shrink-0'>{listTabBadge}</span>
              {renderStageInfoGroup()}
              {parentLink ? (
                <span className='ml-1 shrink-0'>{parentLink}</span>
              ) : null}
            </div>
          </div>
        </div>

        {/* Stage trail sits in the row's flow between title and actions, so
            it shrinks (and its step labels ellipsize) instead of overlapping
            the request title on narrower screens. */}
        {stageTrail.length > 0 ? (
          <div className='hidden min-w-0 flex-auto items-center justify-center md:flex'>
            <StageTrail
              items={stageTrail}
              since={stageSince}
              subProcesses={subProcesses}
            />
          </div>
        ) : null}

        <div className='ml-auto flex shrink-0 flex-nowrap items-center gap-2 sm:gap-3'>
          <div className='flex shrink-0 items-center gap-1.5'>
            {(() => {
              const raw = String(budget ?? '').trim()
              if (!raw) return null
              const amountNum = Number(raw.replace(/[^0-9.-]/g, ''))
              const isAmount =
                /\d/.test(raw) &&
                Number.isFinite(amountNum) &&
                !/[a-z]/i.test(raw)
              const code = String(currency || '')
                .trim()
                .toUpperCase()
              const currencyLabel = code.length === 3 ? `${code} - $` : '$'
              return (
                <div className='mr-1 flex flex-col border-r border-[var(--gray-3)] pr-2 text-right sm:mr-1.5 sm:pr-3'>
                  <span className='mb-1 text-[9px] leading-none font-semibold whitespace-nowrap text-[var(--gray-11)] sm:text-[10px]'>
                    {t`Budget`}
                  </span>
                  <span className='text-[12px] leading-tight font-semibold whitespace-nowrap text-[var(--primary-9)] sm:text-[13px]'>
                    {isAmount
                      ? `${currencyLabel} ${amountNum.toLocaleString(
                          undefined,
                          {
                            maximumFractionDigits: 2,
                            minimumFractionDigits: 2,
                          },
                        )}`
                      : raw}
                  </span>
                </div>
              )
            })()}
            {(() => {
              const amountNum = Number(
                String(totalAmount ?? '')
                  .replace(/[^0-9.-]/g, '')
                  .trim(),
              )
              if (!Number.isFinite(amountNum) || amountNum === 0) return null
              const formatted = amountNum.toLocaleString(undefined, {
                maximumFractionDigits: 2,
                minimumFractionDigits: 2,
              })
              const code = String(currency || '')
                .trim()
                .toUpperCase()
              const currencyLabel = code.length === 3 ? `${code} - $` : '$'
              return (
                <div className='mr-1 flex flex-col border-r border-[var(--gray-3)] pr-2 text-right sm:mr-1.5 sm:pr-3'>
                  <span className='mb-1 text-[9px] leading-none font-semibold whitespace-nowrap text-[var(--gray-11)] sm:text-[10px]'>
                    {t`Quote Total`}
                  </span>
                  <span className='text-[12px] leading-tight font-semibold whitespace-nowrap text-[var(--primary-9)] sm:text-[13px]'>
                    {currencyLabel} {formatted}
                  </span>
                </div>
              )
            })()}
            {rightViewTabs.map((tab) => (
              <Tooltip content={tab.label} key={tab.id} position='bottom'>
                <button
                  aria-label={tab.label}
                  type='button'
                  className={cn(
                    'flex size-8 cursor-pointer items-center justify-center rounded-lg transition-all hover:bg-gray-2 active:scale-95',
                    rightView === tab.id
                      ? 'bg-primary-2 text-primary-11'
                      : 'text-gray-10',
                  )}
                  onClick={() => setRightView(tab.id)}
                >
                  <Indicator
                    disabled={tab.count === 0}
                    label={tab.count > 0 ? tab.count : undefined}
                    offset={0.1}
                  >
                    <Icon className='size-4' name={tab.icon} />
                  </Indicator>
                </button>
              </Tooltip>
            ))}
          </div>

          {/* AI Insights Toggle & Overlay */}
          {enableAIInsights && (
            <div className='relative' ref={containerRef}>
              <AiInsightsTrigger
                active={showAIInsights}
                processing={isProcessing}
                score={insightContent ? agentData?.score : undefined}
                onClick={() =>
                  !isProcessing && setShowAIInsights(!showAIInsights)
                }
              />

              <AnimatePresence>
                {showAIInsights && (
                  <motion.div
                    animate={{ opacity: 1, scale: 1, y: 0 }}
                    className='absolute top-full right-0 z-[100] mt-3 min-w-[500px] rounded-xl border border-[var(--gray-3)] bg-surface/95 p-4 shadow-2xl backdrop-blur-md'
                    exit={{ opacity: 0, scale: 0.95, y: 10 }}
                    initial={{ opacity: 0, scale: 0.95, y: 10 }}
                  >
                    <div className='flex flex-col gap-4'>
                      {/* AI Insights Section */}
                      <div className='flex flex-col'>
                        <div className='mb-3 flex items-center justify-between gap-3 border-b border-[var(--gray-2)] pb-2.5'>
                          <div className='flex items-center gap-2'>
                            <AiBrandIcon className='size-[20px] text-[var(--primary-9)]' />
                            <span className='text-[14px] font-semibold text-[var(--gray-13)]'>
                              {insightTitle}
                            </span>
                          </div>
                          <button
                            aria-label={t`Close AI Insights`}
                            className='flex shrink-0 cursor-pointer items-center justify-center rounded-lg p-1 text-[var(--gray-8)] transition-all hover:bg-[var(--gray-2)] hover:text-[var(--gray-12)] active:scale-95'
                            onClick={() => setShowAIInsights(false)}
                          >
                            <Icon className='size-4' name='lucide:x' />
                          </button>
                        </div>
                        {insightPanelBody}
                      </div>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          )}

          {!isProcessing && extraActions ? (
            <div className='flex shrink-0 items-center border-l border-gray-3 pl-3'>
              {extraActions}
            </div>
          ) : null}

          {!isProcessing && actions && actions.length > 0 && (
            <div className='flex shrink-0 items-center gap-2 border-l border-gray-3 pl-3'>
              {actions.map((action: any) => {
                const label = String(action?.label || '').toLowerCase()
                const btnColor = resolveActionColor(action)
                const borderClass = ACTION_BORDER_CLASS[btnColor]
                let defaultIcon = action?.icon
                if (!defaultIcon) {
                  if (label.includes('approve')) defaultIcon = 'lucide:check'
                  else if (isRejectLikeAction(label)) defaultIcon = 'lucide:x'
                  else defaultIcon = 'lucide:arrow-right'
                }

                const actionVal = String(action?.value || action?.label || '')
                const isThisAction = effectiveActiveAction
                  ? actionVal.toLowerCase() ===
                    String(effectiveActiveAction).toLowerCase()
                  : true
                const isThisActionLoading = Boolean(
                  (action?.loading !== undefined
                    ? action.loading
                    : approveLoading) && isThisAction,
                )
                const isOtherActionLoading = Boolean(
                  approveLoading && !isThisAction,
                )
                const isDisabled = Boolean(
                  isProcessing || action?.disabled || isOtherActionLoading,
                )

                const btn = (
                  <Button
                    color={btnColor}
                    disabled={isDisabled}
                    icon={defaultIcon}
                    iconClass='size-4'
                    label={action?.label}
                    loading={isThisActionLoading}
                    size='md'
                    variant='subtle'
                    className={cn(
                      borderClass,
                      'h-8 justify-center rounded-lg px-3.5 text-[13px] font-semibold',
                      isDisabled &&
                        'pointer-events-none cursor-not-allowed opacity-50',
                    )}
                    onClick={(e: any) => {
                      if (isDisabled || approveLoading) return
                      setLocalActiveAction(actionVal)
                      if (action.onClick) {
                        action.onClick(e)
                      } else {
                        onApprove?.(action?.value || action?.label)
                      }
                    }}
                  />
                )

                return (
                  <div
                    className='flex items-center gap-1.5'
                    key={action?.value || action?.label}
                  >
                    {action.renderWrapper ? action.renderWrapper(btn) : btn}
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </OverlayHeaderWrapper>
    )
  }

  return (
    <OverlayHeaderWrapper className='min-h-14 w-full min-w-0 flex-nowrap items-center justify-between gap-x-3 gap-y-2 px-4 py-2 max-md:flex-wrap max-md:px-3'>
      {/* Left Side Group: Request Number + Navigation Buttons */}
      <div className='flex min-w-0 flex-1 flex-nowrap items-center gap-2 max-md:basis-full max-md:flex-wrap sm:gap-2.5'>
        {/* Navigation & Request Group */}
        <div className='flex min-w-0 items-center gap-1 sm:gap-1.5'>
          {/* Back Icon + Previous Request Icon (tight spacing) */}
          <div className='flex shrink-0 items-center gap-0.5'>
            {!isGuestShare && (
              <IconButton
                className='-ml-1 size-7 shrink-0 cursor-pointer hover:bg-[var(--gray-2)]'
                color='gray'
                icon='tabler:arrow-left'
                size='sm'
                variant='ghost'
                onClick={onBack}
              />
            )}
            {!isGuestShare && (
              <Tooltip content={t`Previous Request`} position='bottom'>
                <IconButton
                  className='size-7 shrink-0 cursor-pointer hover:bg-surface'
                  color='gray'
                  disabled={!onPrev}
                  icon='tabler:chevron-left'
                  size='sm'
                  variant='ghost'
                  onClick={onPrev}
                />
              </Tooltip>
            )}
          </div>

          {/* Request Number */}
          <TruncatedExpandText
            as='h1'
            className='text-[13px] font-semibold tracking-tight text-[var(--gray-13)] sm:text-[14px] md:text-[15px]'
            value={requestNo}
            fit
          />

          {/* Next Request Icon + Info Icon (tight spacing) */}
          <div className='flex shrink-0 items-center gap-0.5'>
            {!isGuestShare && (
              <Tooltip content={t`Next Request`} position='bottom'>
                <IconButton
                  className='size-7 shrink-0 cursor-pointer hover:bg-surface'
                  color='gray'
                  disabled={!onNext}
                  icon='tabler:chevron-right'
                  size='sm'
                  variant='ghost'
                  onClick={onNext}
                />
              </Tooltip>
            )}
            <span className='mx-1 shrink-0'>{listTabBadge}</span>
            {renderStageInfoGroup()}
          </div>
        </div>
        <div className='flex shrink-0 flex-wrap items-center gap-1.5 max-md:min-w-0 max-md:shrink sm:gap-2'>
          {poNumber && poNumber !== '-' && poNumber !== 'N/A' && (
            <span className='animate-in fade-in slide-in-from-left-2 shrink-0 rounded-full border border-[var(--gray-3)] bg-[var(--gray-1)] px-2.5 py-0.5 text-[10px] font-semibold whitespace-nowrap text-[var(--gray-11)] duration-300 sm:text-[11px]'>
              {`# ${poNumber.replace(/^#\s*/, '')}`}
            </span>
          )}
          {status &&
            !statusRepeatsDuplicate &&
            (isProcessing && percent !== undefined
              ? (() => {
                  const styles = getProgressStyles(percent)
                  return (
                    <div
                      className={cn(
                        'animate-in fade-in zoom-in-95 relative overflow-hidden rounded-full border px-3 py-1 text-[11px] font-semibold transition-all duration-300',
                        styles.badge,
                      )}
                    >
                      {/* Progress Fill Layer */}
                      <div
                        style={{ width: `${percent}%` }}
                        className={cn(
                          'absolute inset-y-0 left-0 transition-all duration-500 ease-out',
                          styles.fill,
                        )}
                      />

                      {/* Content Layer */}
                      <span className='relative z-10 flex items-center gap-1.5'>
                        {percent < 100 && (
                          <Icon
                            name='tabler:loader-2'
                            className={cn(
                              'h-3.5 w-3.5 animate-spin',
                              styles.icon,
                            )}
                          />
                        )}
                        <span>{localizeRequestStatus(i18n, status)}</span>
                      </span>
                    </div>
                  )
                })()
              : (() => {
                  const dec = String(status || '').toUpperCase()
                  let iconName = ''
                  let badgeColorClass = ''
                  let isLoaderIcon = false

                  if (
                    dec === 'APPROVED' ||
                    dec === 'MATCHED' ||
                    dec === 'VERIFIED'
                  ) {
                    iconName = 'tabler:circle-check'
                    badgeColorClass =
                      'border-[var(--green-9)] bg-[var(--green-9)] text-white'
                  } else if (
                    dec === 'REJECTED' ||
                    dec === 'NO MATCH' ||
                    dec === 'NOT MATCHED'
                  ) {
                    iconName = 'tabler:alert-circle'
                    badgeColorClass =
                      'border-[var(--red-9)] bg-[var(--red-9)] text-white'
                  } else if (
                    dec === 'PARTIALLY APPROVED' ||
                    dec === 'PARTIALLY_APPROVED' ||
                    dec === 'PARTIALLY MATCHED' ||
                    dec === 'PARTIAL MATCH'
                  ) {
                    iconName = 'tabler:alert-triangle'
                    badgeColorClass =
                      'border-transparent bg-[var(--orange-9)] text-white'
                  } else if (/^NON[\s_-]?INVOICE$/.test(dec)) {
                    // Not an invoice: closed, neither a pass nor a failure.
                    iconName = 'tabler:file-off'
                    badgeColorClass =
                      'border-[var(--gray-9)] bg-[var(--gray-9)] text-white'
                  } else if (
                    dec.includes('ANALYZING') ||
                    dec.includes('FINALIZING') ||
                    dec.includes('FETCHING') ||
                    dec.includes('INITIATING') ||
                    dec.includes('SETTING UP')
                  ) {
                    iconName = 'tabler:loader-2'
                    badgeColorClass =
                      'border-[var(--orange-9)] bg-[var(--orange-9)] text-white'
                    isLoaderIcon = true
                  } else {
                    iconName = 'tabler:clock'
                    badgeColorClass =
                      'border-[var(--orange-9)] bg-[var(--orange-9)] text-white'
                  }

                  return (
                    <span
                      className={cn(
                        'animate-in fade-in zoom-in-95 flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-semibold transition-all duration-300',
                        badgeColorClass,
                      )}
                    >
                      <Icon
                        name={iconName}
                        className={cn(
                          'h-3.5 w-3.5',
                          isLoaderIcon && 'animate-spin',
                        )}
                      />
                      <span>{localizeRequestStatus(i18n, status)}</span>
                    </span>
                  )
                })())}

          {/* Duplicate Detection Badge */}
          {isDuplicate && (
            <Tooltip
              position='bottom'
              content={
                duplicateMessage ||
                t`Potential duplicate invoice detected in ERP records`
              }
            >
              <span className='animate-in fade-in zoom-in-95 flex items-center gap-1 rounded-md border border-transparent bg-[var(--red-9)] px-2 py-0.5 text-[11px] font-semibold text-white shadow-2xs transition-all duration-300'>
                <Icon className='h-3.5 w-3.5' name='lucide:copy-check' />
                <span>{t`Duplicate`}</span>
              </span>
            </Tooltip>
          )}

          {/* BackOrder Detection Badge */}
          {isBackOrder && (
            <Tooltip
              position='bottom'
              content={
                backOrderMessage ||
                t`Backorder detected on purchase order fulfillment`
              }
            >
              <span className='animate-in fade-in zoom-in-95 flex items-center gap-1 rounded-md border border-transparent bg-[var(--orange-9)] px-2 py-0.5 text-[11px] font-semibold text-white shadow-2xs transition-all duration-300'>
                <Icon className='h-3.5 w-3.5' name='lucide:package-x' />
                <span>{t`Backorder`}</span>
              </span>
            </Tooltip>
          )}
        </div>
      </div>

      {/* Right Side Group: Total Amount + Actions */}
      <div className='ml-auto flex shrink-0 flex-wrap items-center gap-2 max-md:ml-0 max-md:w-full max-md:shrink max-md:justify-between sm:gap-2.5'>
        {(() => {
          const getCurrencyDisplay = (curr: string) => {
            if (!curr) return '$'
            const symbols: { [key: string]: string } = {
              AED: 'د.إ',
              AUD: '$',
              CAD: '$',
              EUR: '€',
              GBP: '£',
              INR: '₹',
              SGD: '$',
              USD: '$',
            }
            const code = curr.length === 3 ? curr.toUpperCase() : null
            const symbol =
              symbols[code || ''] || (curr.length === 1 ? curr : '$')
            if (code && code !== symbol) return `${code} - ${symbol}`
            return symbol
          }

          const formatAmount = (val: any) => {
            if (!val || val === '0.00') return '0.00'
            const num =
              typeof val === 'number'
                ? val
                : Number.parseFloat(String(val).replace(/[^0-9.-]+/g, ''))
            return Number.isNaN(num)
              ? '0.00'
              : num.toLocaleString(undefined, {
                  maximumFractionDigits: 2,
                  minimumFractionDigits: 2,
                })
          }

          const currDisplay = getCurrencyDisplay(currency || '')
          const amountsLoading = isAmountStillLoading({
            completedAtUtc: selectedItem?.completedAtUtc,
            isProcessing,
            status,
          })

          const parseVal = (val: any) => {
            if (!val) return 0
            const num = Number.parseFloat(String(val).replace(/[^0-9.-]+/g, ''))
            return Number.isNaN(num) ? 0 : num
          }

          const invoiceNum = parseVal(totalAmount)
          const poNum = parseVal(poValue)

          let invoiceValueColorClass = 'text-[var(--gray-13)]'
          if (invoiceNum > 0 && poNum > 0) {
            if (invoiceNum === poNum) {
              invoiceValueColorClass = 'text-[var(--green-9)]'
            } else if (invoiceNum < poNum) {
              invoiceValueColorClass = 'text-[var(--red-9)]'
            }
          }
          if (
            invoiceValueColorClass === 'text-[var(--gray-13)]' &&
            poNumber &&
            poNumber !== '-' &&
            poNumber !== 'N/A'
          ) {
            invoiceValueColorClass = 'text-[var(--green-9)]'
          }

          return (
            <div className='flex shrink-0 items-center gap-2 sm:gap-2.5'>
              <div className='flex flex-col border-[var(--gray-3)] pl-2 text-right sm:pl-2.5'>
                <span className='mb-1 text-[9px] leading-none font-semibold whitespace-nowrap text-[var(--gray-11)] sm:text-[10px]'>
                  {t`Invoice Value`}
                </span>
                <div
                  className={cn(
                    'flex items-center justify-end',
                    invoiceValueColorClass,
                  )}
                >
                  {formatAmount(totalAmount) === '0.00' ? (
                    amountsLoading ? (
                      <div className='h-3 w-12 animate-pulse rounded bg-[var(--gray-4)] sm:w-16' />
                    ) : (
                      <span className='text-[12px] leading-tight font-semibold text-[var(--gray-9)] sm:text-[13px]'>
                        -
                      </span>
                    )
                  ) : (
                    <span className='text-[12px] leading-tight font-semibold whitespace-nowrap sm:text-[13px]'>
                      {currDisplay} {formatAmount(totalAmount)}
                    </span>
                  )}
                </div>
              </div>
              <div className='flex flex-col border-l border-[var(--gray-3)] pl-2 text-right sm:pl-2.5'>
                <span className='mb-1 text-[9px] leading-none font-semibold whitespace-nowrap text-[var(--gray-11)] sm:text-[10px]'>
                  {t`PO Value`}
                </span>
                <div className='flex items-center justify-end text-[var(--primary-9)]'>
                  {formatAmount(poValue) === '0.00' ? (
                    amountsLoading ? (
                      <div className='h-3 w-12 animate-pulse rounded bg-[var(--gray-4)] sm:w-16' />
                    ) : (
                      <span className='text-[12px] leading-tight font-semibold text-[var(--gray-9)] sm:text-[13px]'>
                        -
                      </span>
                    )
                  ) : (
                    <span className='text-[12px] leading-tight font-semibold whitespace-nowrap sm:text-[13px]'>
                      {currDisplay} {formatAmount(poValue)}
                    </span>
                  )}
                </div>
              </div>
            </div>
          )
        })()}

        <div className='flex shrink-0 items-center gap-1.5 sm:gap-2'>
          {/* AI Insights Toggle & Overlay */}
          {enableAIInsights && (
            <div className='relative' ref={containerRef}>
              <AiInsightsTrigger
                active={showAIInsights}
                processing={isProcessing}
                score={insightContent ? agentData?.score : undefined}
                onClick={() =>
                  !isProcessing && setShowAIInsights(!showAIInsights)
                }
              />

              <AnimatePresence>
                {showAIInsights && (
                  <motion.div
                    animate={{ opacity: 1, scale: 1, y: 0 }}
                    className='absolute top-full right-0 z-[100] mt-3 min-w-[500px] rounded-xl border border-[var(--gray-3)] bg-surface/95 p-4 shadow-2xl backdrop-blur-md'
                    exit={{ opacity: 0, scale: 0.95, y: 10 }}
                    initial={{ opacity: 0, scale: 0.95, y: 10 }}
                  >
                    <div className='flex flex-col gap-4'>
                      {/* AI Insights Section */}
                      <div className='flex flex-col'>
                        <div className='mb-3 flex items-center justify-between gap-3 border-b border-[var(--gray-2)] pb-2.5'>
                          <div className='flex items-center gap-2'>
                            <AiBrandIcon className='size-[20px] text-[var(--primary-9)]' />
                            <span className='text-[14px] font-semibold text-[var(--gray-13)]'>
                              {insightTitle}
                            </span>
                          </div>
                          <button
                            aria-label={t`Close AI Insights`}
                            className='flex shrink-0 cursor-pointer items-center justify-center rounded-lg p-1 text-[var(--gray-8)] transition-all hover:bg-[var(--gray-2)] hover:text-[var(--gray-12)] active:scale-95'
                            onClick={() => setShowAIInsights(false)}
                          >
                            <Icon className='size-4' name='lucide:x' />
                          </button>
                        </div>
                        {insightPanelBody}
                      </div>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          )}

          {/* Share Button — Canva-style user picker */}
          {!isProcessing && !hideShare && (
            <div className='relative' ref={shareRef}>
              <button
                type='button'
                className={cn(
                  'flex h-8 cursor-pointer items-center justify-center gap-2 rounded-lg border px-3.5 text-[13px] font-semibold transition-all hover:shadow-sm active:scale-95',
                  showShare
                    ? 'border-[var(--primary-6)] bg-[var(--primary-1)] text-[var(--primary-9)]'
                    : 'border-[var(--gray-3)] bg-surface text-[var(--gray-11)] hover:border-[var(--gray-5)] hover:text-[var(--gray-13)]',
                )}
                onClick={() => {
                  setShowShare(!showShare)
                  setShareSearch('')
                }}
              >
                <Icon className='size-4' name='tabler:user-share' />
                <span>{t`Share`}</span>
                {sharedUsers.size > 0 && (
                  <span className='flex h-4 min-w-[16px] items-center justify-center rounded-full bg-[var(--primary-9)] px-1 text-[10px] font-bold text-white'>
                    {sharedUsers.size}
                  </span>
                )}
              </button>

              <AnimatePresence>
                {showShare && (
                  <motion.div
                    animate={{ opacity: 1, scale: 1, y: 0 }}
                    className='ez-scrollbar absolute top-full right-0 z-[100] mt-3 max-h-[calc(100vh-140px)] w-[460px] max-w-[calc(100vw-24px)] overflow-y-auto overscroll-contain rounded-xl border border-[var(--gray-3)] bg-surface shadow-2xl backdrop-blur-md'
                    exit={{ opacity: 0, scale: 0.95, y: 10 }}
                    initial={{ opacity: 0, scale: 0.95, y: 10 }}
                    transition={{ duration: 0.15 }}
                  >
                    {/* Header */}
                    <div className='flex items-center justify-between border-b border-[var(--gray-2)] px-4 py-3'>
                      <div className='flex items-center gap-2'>
                        <Icon
                          className='size-4 text-[var(--primary-9)]'
                          name='tabler:user-share'
                        />
                        <span className='text-[13px] font-semibold text-[var(--gray-13)]'>
                          {t`Share Request`}
                        </span>
                      </div>
                      <button
                        className='flex cursor-pointer items-center justify-center rounded-md p-1 text-[var(--gray-8)] transition-all hover:bg-[var(--gray-2)] hover:text-[var(--gray-12)] active:scale-95'
                        onClick={() => {
                          setShowShare(false)
                          setSelectedUsersToShare({})
                          setShareSearch('')
                        }}
                      >
                        <Icon className='size-3.5' name='lucide:x' />
                      </button>
                    </div>

                    {/* Search */}
                    <div className='px-3 pt-3 pb-2'>
                      <div className='flex items-center gap-2 rounded-lg border border-[var(--gray-3)] bg-surface px-3 py-1.5 transition-all focus-within:border-[var(--primary-7)] focus-within:ring-1 focus-within:ring-[var(--primary-4)]'>
                        <div className='flex min-w-0 flex-1 flex-wrap items-center gap-2'>
                          <Icon
                            className='size-4 shrink-0 text-[var(--gray-9)]'
                            name='tabler:search'
                          />

                          <input
                            className='min-w-[120px] flex-1 bg-transparent text-[13px] font-medium text-[var(--gray-13)] placeholder:text-[var(--gray-8)] focus:outline-none'
                            type='text'
                            value={shareSearch}
                            autoFocus
                            placeholder={
                              Object.keys(selectedUsersToShare).length > 0
                                ? t`Add more people...`
                                : t`Add names or emails`
                            }
                            onChange={(e) => setShareSearch(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ',') {
                                e.preventDefault()
                                const val = shareSearch.trim().replace(/,$/, '')
                                if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val)) {
                                  setSelectedUsersToShare((prev) => ({
                                    ...prev,
                                    [val]: {
                                      permission: globalShareRole.id,
                                      user: {
                                        email: val,
                                        id: val,
                                        isExternal: true,
                                        name: val,
                                      },
                                    },
                                  }))
                                  setShareSearch('')
                                }
                              }
                            }}
                          />
                        </div>

                        <div className='h-4 w-px shrink-0 bg-[var(--gray-3)]' />
                        <div className='relative shrink-0'>
                          <button
                            className='flex cursor-pointer items-center gap-1 rounded px-2 py-1 text-[13px] font-semibold text-[var(--gray-12)] transition-colors hover:bg-[var(--gray-2)]'
                            onClick={() =>
                              setShowRoleDropdown(!showRoleDropdown)
                            }
                          >
                            {globalShareRole.name}
                            <Icon
                              className='size-3.5 text-[var(--gray-9)]'
                              name='lucide:chevron-down'
                            />
                          </button>
                          {showRoleDropdown && (
                            <div className='absolute top-full right-0 z-[110] mt-1 min-w-[120px] rounded-lg border border-[var(--gray-3)] bg-surface py-1 shadow-lg'>
                              {shareRoleOptions.map((opt) => (
                                <button
                                  className='flex w-full cursor-pointer items-center justify-between px-3 py-1.5 text-left text-[13px] font-medium transition-colors hover:bg-[var(--gray-2)]'
                                  key={opt.id}
                                  onClick={() => {
                                    setGlobalShareRole(opt)
                                    setShowRoleDropdown(false)
                                  }}
                                >
                                  <span>{opt.name}</span>
                                  {globalShareRole.id === opt.id && (
                                    <Icon
                                      className='size-3.5 text-[var(--primary-9)]'
                                      name='lucide:check'
                                    />
                                  )}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* User List */}
                    <div className='py-1'>
                      {usersLoading ? (
                        <div className='flex flex-col gap-2 px-2 py-2'>
                          {[1, 2, 3].map((i) => (
                            <div
                              className='flex items-center gap-3 rounded-lg px-2 py-2'
                              key={i}
                            >
                              <div className='h-8 w-8 animate-pulse rounded-full bg-[var(--gray-3)]' />
                              <div className='flex flex-1 flex-col gap-1.5'>
                                <div className='h-3 w-28 animate-pulse rounded bg-[var(--gray-3)]' />
                                <div className='h-2.5 w-40 animate-pulse rounded bg-[var(--gray-3)]' />
                              </div>
                            </div>
                          ))}
                        </div>
                      ) : !shareSearch ? (
                        <SharePeopleList
                          canAddUsers={canAddUsers}
                          licences={licences}
                          people={sharePeople}
                          roleOptions={shareRoleOptions}
                          onAddToUserListChange={(key, value) => {
                            const id = key.slice('pending:'.length)
                            setPendingMeta((prev) => ({
                              ...prev,
                              [id]: { ...prev[id], addToUserList: value },
                            }))
                          }}
                          onExpiryChange={(key, value) =>
                            void handleShareExpiryChange(key, value)
                          }
                          onRemove={(key) => void handleShareRemove(key)}
                          onRoleChange={(key, role) =>
                            void handleShareRoleChange(key, role)
                          }
                        />
                      ) : users.length > 0 ||
                        Object.keys(selectedUsersToShare).length > 0 ? (
                        [
                          ...users,
                          ...Object.values(selectedUsersToShare)
                            .map((s: any) => s.user)
                            .filter(
                              (su) =>
                                !users.some(
                                  (u: any) =>
                                    String(
                                      u.userId ||
                                        u.id ||
                                        u.value ||
                                        u.loginName ||
                                        u.email,
                                    ) ===
                                    String(
                                      su.userId ||
                                        su.id ||
                                        su.value ||
                                        su.loginName ||
                                        su.email,
                                    ),
                                ),
                            ),
                        ]
                          .sort((a: any, b: any) => {
                            const aId = String(
                              a.userId ||
                                a.id ||
                                a.value ||
                                a.loginName ||
                                a.email,
                            )
                            const bId = String(
                              b.userId ||
                                b.id ||
                                b.value ||
                                b.loginName ||
                                b.email,
                            )
                            const aSelected = !!selectedUsersToShare[aId]
                            const bSelected = !!selectedUsersToShare[bId]
                            if (aSelected && !bSelected) return -1
                            if (!aSelected && bSelected) return 1
                            return 0
                          })
                          .map((user: any) => {
                            const id = String(
                              user.userId ||
                                user.id ||
                                user.value ||
                                user.loginName ||
                                user.email,
                            )
                            const name = getDisplayName(user)
                            const email = getEmail(user)
                            const initials = getInitials(user)
                            const avatarColor = getAvatarColor(email || name)
                            const isShared = sharedUsers.has(id)
                            const isSelectedToShare = !!selectedUsersToShare[id]
                            const isOwner =
                              ticketUserId &&
                              (String(user.userId) === String(ticketUserId) ||
                                String(user.id) ===
                                  String(ticketUserId.toLowerCase()) ||
                                String(user.value) === String(ticketUserId) ||
                                String(user.loginName) === String(ticketUserId))
                            // console.log(user, ticketUserId?.toLowerCase(), "Selected user session")
                            return (
                              <div
                                key={id}
                                className={cn(
                                  'group flex w-full items-center justify-between gap-3 rounded-lg px-2 py-1.5 transition-all hover:bg-[var(--gray-2)]/50',
                                  isShared && 'opacity-90',
                                  isSelectedToShare &&
                                    'bg-[var(--primary-2)]/30',
                                  isOwner && 'bg-[var(--primary-1)]/40',
                                )}
                              >
                                {/* Left Side: Checkbox + Avatar + User Info */}
                                <div
                                  className='flex min-w-0 flex-1 cursor-pointer items-center gap-3'
                                  onClick={() =>
                                    !isShared &&
                                    !isOwner &&
                                    handleToggleSelectUser(user)
                                  }
                                >
                                  {isOwner ? (
                                    <Tooltip content={t`Request Owner`}>
                                      <div className='flex w-5 shrink-0 items-center justify-center'>
                                        <Icon
                                          className='size-4 text-[var(--primary-9)]'
                                          name='tabler:crown'
                                        />
                                      </div>
                                    </Tooltip>
                                  ) : (
                                    <div
                                      className='flex shrink-0 items-center justify-center'
                                      onClick={(e) => e.stopPropagation()}
                                    >
                                      <InputCheckbox
                                        checked={isShared || isSelectedToShare}
                                        className='cursor-pointer'
                                        disabled={isShared}
                                        onChange={() =>
                                          handleToggleSelectUser(user)
                                        }
                                      />
                                    </div>
                                  )}

                                  {/* Avatar */}
                                  <div
                                    className={cn(
                                      'flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[11px] font-bold shadow-sm',
                                      avatarColor,
                                    )}
                                  >
                                    {initials}
                                  </div>

                                  {/* Name & Email: Tooltip wraps each line in an
                                      inline box, so stack them or they sit side by side. */}
                                  <div className='flex min-w-0 flex-1 flex-col'>
                                    <Tooltip
                                      className='max-w-full'
                                      content={name}
                                    >
                                      <p className='truncate text-[12px] font-semibold text-[var(--gray-13)]'>
                                        {name}
                                      </p>
                                    </Tooltip>
                                    {email && (
                                      <Tooltip
                                        className='max-w-full'
                                        content={email}
                                      >
                                        <p className='truncate text-[11px] text-[var(--gray-9)]'>
                                          {email}
                                        </p>
                                      </Tooltip>
                                    )}
                                  </div>
                                </div>

                                {/* Right Side: Invite / Shared / Dropdown selector */}
                                <div
                                  className='shrink-0'
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  {isOwner ? (
                                    <span className='flex items-center gap-1 rounded-full border border-[var(--primary-4)] bg-[var(--primary-2)] px-2.5 py-0.5 text-[10px] font-semibold text-[var(--primary-9)]'>
                                      <Icon
                                        className='size-3'
                                        name='tabler:crown'
                                      />
                                      {t`Owner`}
                                    </span>
                                  ) : isShared ? (
                                    <span className='flex items-center gap-1 rounded-full bg-[var(--green-2)] px-2.5 py-0.5 text-[10px] font-semibold text-[var(--green-9)]'>
                                      <Icon
                                        className='size-3'
                                        name='tabler:check'
                                      />
                                      {t`Invited`}
                                    </span>
                                  ) : isSelectedToShare ? (
                                    <div
                                      className='relative shrink-0'
                                      onClick={(e) => e.stopPropagation()}
                                    >
                                      <button
                                        className='flex cursor-pointer items-center gap-1 rounded-md border border-[var(--gray-3)] bg-surface px-2.5 py-1 text-[11px] font-semibold text-[var(--gray-12)] transition-colors hover:bg-[var(--gray-2)]'
                                        onClick={() =>
                                          setOpenUserDropdown(
                                            openUserDropdown === id ? null : id,
                                          )
                                        }
                                      >
                                        {shareRoleOptions.find(
                                          (opt) =>
                                            opt.id ===
                                            (selectedUsersToShare[id]
                                              ?.permission ||
                                              globalShareRole.id),
                                        )?.name ||
                                          selectedUsersToShare[id]
                                            ?.permission ||
                                          globalShareRole.id}
                                        <Icon
                                          className='size-3 text-[var(--gray-9)]'
                                          name='lucide:chevron-down'
                                        />
                                      </button>
                                      {openUserDropdown === id && (
                                        <div className='absolute top-full right-0 z-[110] mt-1 min-w-[100px] rounded-lg border border-[var(--gray-3)] bg-surface py-1 shadow-lg'>
                                          {shareRoleOptions.map((opt) => (
                                            <button
                                              className='flex w-full cursor-pointer items-center justify-between px-3 py-1.5 text-left text-[11px] font-medium transition-colors hover:bg-[var(--gray-2)]'
                                              key={opt.id}
                                              onClick={() => {
                                                setSelectedUsersToShare(
                                                  (prev) => ({
                                                    ...prev,
                                                    [id]: {
                                                      ...prev[id],
                                                      permission: opt.id,
                                                    },
                                                  }),
                                                )
                                                setOpenUserDropdown(null)
                                              }}
                                            >
                                              <span>{opt.name}</span>
                                              {(selectedUsersToShare[id]
                                                ?.permission ||
                                                globalShareRole.id) ===
                                                opt.id && (
                                                <Icon
                                                  className='size-3.5 text-[var(--primary-9)]'
                                                  name='lucide:check'
                                                />
                                              )}
                                            </button>
                                          ))}
                                        </div>
                                      )}
                                    </div>
                                  ) : null}
                                </div>
                              </div>
                            )
                          })
                      ) : null}
                    </div>

                    {/* Share Invite Button */}
                    {(() => {
                      const isEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(
                        shareSearch,
                      )
                      const hasSelectedUsers =
                        Object.keys(selectedUsersToShare).length > 0
                      const showFooter =
                        hasSelectedUsers || shareSearch.length > 0
                      const canShare = hasSelectedUsers || isEmail

                      return showFooter ? (
                        <div className='flex flex-col gap-3 border-t border-[var(--gray-2)] bg-surface p-4'>
                          <div
                            className='flex w-fit cursor-pointer items-center gap-2'
                            onClick={() =>
                              setSendNotification(!sendNotification)
                            }
                          >
                            <InputCheckbox
                              checked={sendNotification}
                              className='cursor-pointer'
                              onChange={() => {}}
                            />
                            <span className='text-[13px] font-medium text-[var(--gray-13)] select-none'>
                              {t`Send notification`}
                            </span>
                          </div>
                          {sendNotification && (
                            <textarea
                              className='w-full rounded-lg border border-[var(--gray-3)] bg-surface p-2.5 text-[13px] font-medium text-[var(--gray-13)] transition-all placeholder:text-[var(--gray-8)] focus:border-[var(--primary-5)] focus:ring-1 focus:ring-[var(--primary-4)] focus:outline-none'
                              placeholder={t`Add message (optional)`}
                              rows={3}
                              value={shareMessage}
                              onChange={(e) => setShareMessage(e.target.value)}
                            />
                          )}
                          <button
                            disabled={!canShare || isSharing}
                            type='button'
                            className={cn(
                              'mt-1 flex h-10 w-full items-center justify-center gap-2 rounded-[10px] text-[14px] font-semibold transition-all',
                              canShare && !isSharing
                                ? 'cursor-pointer bg-[var(--primary-9)] text-white shadow-sm hover:bg-[var(--primary-10)] hover:shadow-md active:scale-[0.98]'
                                : 'cursor-not-allowed bg-[var(--gray-3)] text-[var(--gray-8)]',
                            )}
                            onClick={handleBulkShare}
                          >
                            {isSharing ? t`Sharing...` : shareButtonLabel}
                          </button>

                          <div className='mt-2 flex items-center justify-between border-t border-[var(--gray-2)] pt-3'>
                            <div className='flex items-center gap-1.5'>
                              <Icon
                                className='size-3.5 text-[var(--gray-13)]'
                                name='lucide:info'
                              />
                              <span className='text-[13px] font-medium text-[var(--gray-13)]'>
                                {t`Notify me when accessed`}
                              </span>
                              <span className='ml-0.5 rounded-full bg-primary-9 px-1.5 py-0.5 text-[10px] leading-none font-bold text-white'>
                                {t`New`}
                              </span>
                            </div>

                            <button
                              aria-checked={notifyAccessed}
                              role='switch'
                              type='button'
                              className={cn(
                                'relative inline-flex h-[20px] w-[36px] shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none',
                                notifyAccessed
                                  ? 'bg-primary-9'
                                  : 'bg-[var(--gray-5)]',
                              )}
                              onClick={() => setNotifyAccessed(!notifyAccessed)}
                            >
                              <span
                                className={cn(
                                  'pointer-events-none inline-block h-4 w-4 transform rounded-full bg-[var(--control-thumb)] shadow ring-0 transition duration-200 ease-in-out',
                                  notifyAccessed
                                    ? 'translate-x-4'
                                    : 'translate-x-0',
                                )}
                              />
                            </button>
                          </div>
                        </div>
                      ) : null
                    })()}
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          )}

          {!isProcessing && (
            <div
              className={cn(
                'flex items-center gap-2',
                // Divider between the icon tools and the review buttons.
                ((isEditing && !hideActions) ||
                  Boolean(actions?.length) ||
                  Boolean(extraActions)) &&
                  'border-l border-gray-3 pl-3',
              )}
            >
              {extraActions}
              {isEditing && !hideActions && (
                <Button
                  color='primary'
                  icon='lucide:save'
                  iconClass='size-4'
                  label={t`Save`}
                  size='md'
                  variant='solid'
                  className={cn(
                    'h-8 justify-center rounded-lg border border-primary-4 px-3.5 text-[13px] font-semibold shadow-sm transition-shadow hover:border-primary-6 hover:shadow-md',
                    approveLoading &&
                      effectiveActiveAction !== 'Save' &&
                      'pointer-events-none cursor-not-allowed opacity-50',
                  )}
                  disabled={Boolean(
                    isProcessing ||
                    (approveLoading && effectiveActiveAction !== 'Save'),
                  )}
                  loading={Boolean(
                    approveLoading &&
                    (effectiveActiveAction === 'Save' ||
                      !effectiveActiveAction),
                  )}
                  onClick={() => {
                    setLocalActiveAction('Save')
                    onApprove?.('Save')
                  }}
                />
              )}

              {actions?.map((action: any) => {
                const label = String(action?.label || '').toLowerCase()
                const btnColor = resolveActionColor(action)
                const btnVariant: 'solid' | 'outline' | 'subtle' | 'ghost' =
                  'subtle'
                const borderClass = ACTION_BORDER_CLASS[btnColor]

                let defaultIcon = action?.icon
                if (!defaultIcon) {
                  if (
                    label === 'approved' ||
                    label === 'approve' ||
                    label.includes('approve')
                  ) {
                    defaultIcon = 'lucide:check'
                  } else if (isRejectLikeAction(label)) {
                    defaultIcon = 'lucide:x'
                  } else {
                    defaultIcon = 'lucide:arrow-right'
                  }
                }

                const actionVal = String(action?.value || action?.label || '')
                const isThisAction = effectiveActiveAction
                  ? actionVal.toLowerCase() ===
                    String(effectiveActiveAction).toLowerCase()
                  : true
                const isThisActionLoading = Boolean(
                  (action?.loading !== undefined
                    ? action.loading
                    : approveLoading) && isThisAction,
                )
                const isOtherActionLoading = Boolean(
                  approveLoading && !isThisAction,
                )
                const isDisabled = Boolean(
                  isProcessing || action?.disabled || isOtherActionLoading,
                )

                const btn = (
                  <Button
                    color={btnColor}
                    disabled={isDisabled}
                    icon={defaultIcon}
                    iconClass='size-4'
                    label={action?.label}
                    loading={isThisActionLoading}
                    size='md'
                    variant={btnVariant}
                    className={cn(
                      borderClass,
                      'h-8 justify-center rounded-lg px-3.5 text-[13px] font-semibold',
                      isDisabled &&
                        'pointer-events-none cursor-not-allowed opacity-50',
                    )}
                    onClick={(e: any) => {
                      if (isDisabled || approveLoading) return
                      setLocalActiveAction(actionVal)
                      if (action.onClick) {
                        action.onClick(e)
                      } else {
                        onApprove?.(action?.value || action?.label)
                      }
                    }}
                  />
                )

                return (
                  <div
                    className='flex items-center gap-1.5'
                    key={action?.value || action?.label}
                  >
                    {action.renderWrapper ? action.renderWrapper(btn) : btn}
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </div>
    </OverlayHeaderWrapper>
  )
}

Header.displayName = 'Header'
export default Header
