import { useLingui } from '@lingui/react/macro'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AnimatePresence, motion } from 'motion/react'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { createPortal } from 'react-dom'
import type { SignRequestSigningMode } from '@/api/v6/folder/signRequest'
import { getUserListQueryOptions } from '@/api/userQueries'
import { getLicenseSummary } from '@/api/v6/license'
import {
  listItemShares,
  revokeItemShare,
  shareErrorMessage,
  updateItemShare,
} from '@/api/v6/shareAccess'
import Icon from '@/components/base/icon/Icon'
import InputCheckbox from '@/components/base/inputs/InputCheckbox'
import InputSegmentedControl from '@/components/base/inputs/InputSegmentedControl'
import SortableContainer from '@/components/base/sortable/SortableContainer'
import SortableItem from '@/components/base/sortable/SortableItem'
import showToast from '@/components/base/toast/showToast'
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
import authUserStore from '@/stores/authUserStore'
import cn from '@/utils/cn'
import { isAdminRole } from '@/utils/sessionPermissions'

export type FolderShareInvitePayload = {
  /** 0 = View, 1 = Manage/Edit, 2 = Sign */
  action: number
  /** New user only: also add them to the organization's user list. */
  addToUserList?: boolean
  email: string
  /** Guest only: when the link stops working (ISO, UTC). */
  expiresAtUtc?: string
  permission: string
}

export type FolderShareMeta = {
  signingMode: SignRequestSigningMode
}

export type FolderShareRoleOption = {
  description?: string
  icon?: string
  id: string
  name: string
}

type FolderSharePopoverProps = {
  allowSign?: boolean
  className?: string
  /** When true, open the popover on mount (e.g. list "Share" action). */
  defaultOpen?: boolean
  /** Hide the Share label — icon + optional tooltip via wrapper. */
  iconOnly?: boolean
  /** Controlled open state — when provided, overrides internal toggle state (e.g. driving the popover from a row menu with no visible trigger). Still fires onOpenChange on close. */
  open?: boolean
  ownerUserId?: string
  roleOptions?: FolderShareRoleOption[]
  /** Pre-mark users already shared with (ids/emails). */
  sharedIds?: Iterable<string>
  /** Optional role per shared email/id (`View` | `Sign` | …). */
  sharedRoles?: Record<string, string>
  /** The file this popover shares: lets it list, change and remove who already has access. */
  shareTarget?: { itemId: string; repositoryId: string }
  successMessage?: string
  title?: string
  triggerClassName?: string
  /** Shows the Share button disabled (e.g. a trial that ended is view only). */
  triggerDisabled?: boolean
  triggerLabel?: string
  onOpenChange?: (open: boolean) => void
  onShare: (
    shares: FolderShareInvitePayload[],
    message: string,
    meta?: FolderShareMeta,
  ) => Promise<boolean | string | void>
}

const roleAction = (role: string) => {
  if (role === 'View') return 0
  if (role === 'Sign') return 2
  return 1
}

const roleIcon = (role: FolderShareRoleOption) => {
  if (role.icon) return role.icon
  if (role.id === 'Sign') return 'lucide:pen-line'
  if (role.id === 'View') return 'lucide:eye'
  if (role.id === 'Manage') return 'lucide:settings-2'
  return 'lucide:shield'
}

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

const userKey = (user: any): string =>
  String(
    user.userId || user.id || user.value || user.loginName || user.email || '',
  )

export default function FolderSharePopover({
  allowSign = true,
  className,
  defaultOpen = false,
  iconOnly = false,
  open,
  ownerUserId,
  roleOptions,
  sharedIds,
  sharedRoles,
  shareTarget,
  successMessage,
  title,
  triggerClassName,
  triggerDisabled,
  triggerLabel,
  onOpenChange,
  onShare,
}: FolderSharePopoverProps) {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const [showShare, setShowShare] = useState(defaultOpen)
  const [shareSearch, setShareSearch] = useState('')
  const [shareMessage, setShareMessage] = useState('')
  const [isSharing, setIsSharing] = useState(false)
  const [sharedUsers, setSharedUsers] = useState<Set<string>>(
    () => new Set(sharedIds ? [...sharedIds] : []),
  )
  const shareRoleOptions = useMemo<FolderShareRoleOption[]>(() => {
    const options =
      roleOptions ||
      ([
        {
          icon: 'lucide:eye',
          id: 'View',
          name: t`View`,
        },
        {
          icon: 'lucide:pen-line',
          id: 'Sign',
          name: t`Sign`,
        },
      ] satisfies FolderShareRoleOption[])
    return allowSign
      ? options
      : options.filter((option) => option.id !== 'Sign')
  }, [allowSign, roleOptions, t])
  const [globalShareRole, setGlobalShareRole] = useState<FolderShareRoleOption>(
    () => shareRoleOptions[0] || { id: 'View', name: 'View' },
  )

  useEffect(() => {
    if (
      !allowSign &&
      (globalShareRole.id === 'Sign' ||
        !shareRoleOptions.some((option) => option.id === globalShareRole.id))
    ) {
      setGlobalShareRole(shareRoleOptions[0] || { id: 'View', name: 'View' })
    }
  }, [allowSign, globalShareRole.id, shareRoleOptions])
  const [showRoleDropdown, setShowRoleDropdown] = useState(false)
  const [openUserDropdown, setOpenUserDropdown] = useState<string | null>(null)
  const [sendNotification, setSendNotification] = useState(true)
  const [selectedUsersToShare, setSelectedUsersToShare] = useState<
    Record<string, { permission: string; user: any }>
  >({})
  const [selectedOrder, setSelectedOrder] = useState<string[]>([])

  const isEmailInput = useMemo(() => {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(shareSearch.trim())
  }, [shareSearch])

  const isAlreadySelected = useMemo(() => {
    return !!selectedUsersToShare[shareSearch.trim()]
  }, [selectedUsersToShare, shareSearch])

  const showPressEnterPrompt = isEmailInput && !isAlreadySelected

  const signingModeOptions = useMemo(
    () => [
      { id: 'non-sequential', name: t`Flexible Order` },
      { id: 'sequential', name: t`Fixed Order` },
    ],
    [t],
  )
  const [signingModeOption, setSigningModeOption] = useState(
    () => signingModeOptions[0],
  )
  const shareRef = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const [panelPos, setPanelPos] = useState<{
    bottom?: number
    left: number
    maxHeight: number
    top?: number
  } | null>(null)
  // The user list scrolls, so its role menu is portalled out to avoid clipping.
  const userDropdownRef = useRef<HTMLDivElement>(null)
  const userDropdownAnchorRef = useRef<HTMLButtonElement | null>(null)
  const [userDropdownPos, setUserDropdownPos] = useState<{
    left: number
    top: number
    width: number
  } | null>(null)

  const { data: rawUsers = [], isLoading: usersLoading } = useQuery(
    getUserListQueryOptions(),
  )

  // People with access: the owner, people already shared with (from the API) and people just chosen.
  const myEmail = authUserStore((state) => state.session?.email)
  const canAddUsers = isAdminRole(authUserStore((state) => state.session?.role))
  const [pendingMeta, setPendingMeta] = useState<
    Record<string, { addToUserList?: boolean; expiresAt?: string }>
  >({})
  const memberEmails = useMemo(
    () =>
      new Set(
        (rawUsers as any[])
          .filter((u) => !isExternalUserRecord(u))
          .map((u) => getEmail(u).toLowerCase()),
      ),
    [rawUsers],
  )
  const externalEmails = useMemo(
    () =>
      new Set(
        (rawUsers as any[])
          .filter((u) => isExternalUserRecord(u))
          .map((u) => getEmail(u).toLowerCase()),
      ),
    [rawUsers],
  )
  const sharesQueryKey = ['item-shares', shareTarget?.itemId]
  const { data: existingShares = [] } = useQuery({
    enabled: showShare && Boolean(shareTarget),
    queryKey: sharesQueryKey,
    staleTime: 0,
    queryFn: () => listItemShares(shareTarget!),
  })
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

  useEffect(() => {
    if (!sharedIds) return
    setSharedUsers(new Set(sharedIds))
  }, [sharedIds])

  useEffect(() => {
    if (!defaultOpen) return
    setShowShare(true)
  }, [defaultOpen])

  useEffect(() => {
    if (open === undefined) return
    setShowShare(open)
  }, [open])

  useEffect(() => {
    onOpenChange?.(showShare)
  }, [showShare, onOpenChange])

  useEffect(() => {
    if (!shareRoleOptions.some((opt) => opt.id === globalShareRole.id)) {
      setGlobalShareRole(shareRoleOptions[0] || { id: 'View', name: 'View' })
    }
  }, [shareRoleOptions, globalShareRole.id])

  useLayoutEffect(() => {
    if (!showShare || !shareRef.current) {
      setPanelPos(null)
      return
    }
    const update = () => {
      const rect = shareRef.current?.getBoundingClientRect()
      if (!rect) return

      const width = Math.min(460, window.innerWidth - 16)
      const gap = 8
      const edge = 8
      const left = Math.min(
        Math.max(edge, rect.right - width),
        window.innerWidth - width - edge,
      )
      const spaceBelow = window.innerHeight - rect.bottom - gap - edge
      const spaceAbove = rect.top - gap - edge
      const preferredMax = Math.min(Math.floor(window.innerHeight * 0.85), 640)
      const minComfortable = 280

      if (spaceBelow >= minComfortable || spaceBelow >= spaceAbove) {
        setPanelPos({
          left,
          maxHeight: Math.max(200, Math.min(preferredMax, spaceBelow)),
          top: rect.bottom + gap,
        })
      } else {
        setPanelPos({
          bottom: window.innerHeight - rect.top + gap,
          left,
          maxHeight: Math.max(200, Math.min(preferredMax, spaceAbove)),
        })
      }
    }
    update()
    window.addEventListener('resize', update)
    window.addEventListener('scroll', update, true)
    return () => {
      window.removeEventListener('resize', update)
      window.removeEventListener('scroll', update, true)
    }
  }, [showShare])

  useLayoutEffect(() => {
    if (!openUserDropdown) {
      setUserDropdownPos(null)
      return
    }
    const update = () => {
      const rect = userDropdownAnchorRef.current?.getBoundingClientRect()
      if (!rect) return

      const width = Math.max(120, rect.width)
      const height = shareRoleOptions.length * 34 + 8
      const gap = 4
      const edge = 8
      const left = Math.min(
        Math.max(edge, rect.right - width),
        window.innerWidth - width - edge,
      )
      const spaceBelow = window.innerHeight - rect.bottom - gap - edge
      const top =
        spaceBelow >= height
          ? rect.bottom + gap
          : Math.max(edge, rect.top - gap - height)

      setUserDropdownPos({ left, top, width })
    }
    update()
    window.addEventListener('resize', update)
    window.addEventListener('scroll', update, true)
    return () => {
      window.removeEventListener('resize', update)
      window.removeEventListener('scroll', update, true)
    }
  }, [openUserDropdown, shareRoleOptions.length])

  useEffect(() => {
    if (!openUserDropdown) return
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as HTMLElement
      if (
        userDropdownRef.current?.contains(target) ||
        userDropdownAnchorRef.current?.contains(target)
      ) {
        return
      }
      setOpenUserDropdown(null)
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [openUserDropdown])

  const users = useMemo(() => {
    if (!shareSearch) {
      return (rawUsers as any[]).filter((user) => {
        const id = userKey(user)
        const isShared = sharedUsers.has(id) || sharedUsers.has(getEmail(user))
        const isOwner =
          ownerUserId &&
          (String(user.userId) === String(ownerUserId) ||
            String(user.id) === String(ownerUserId).toLowerCase() ||
            String(user.value) === String(ownerUserId) ||
            String(user.loginName) === String(ownerUserId))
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
  }, [rawUsers, shareSearch, sharedUsers, ownerUserId])

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as HTMLElement
      if (
        shareRef.current?.contains(target) ||
        panelRef.current?.contains(target) ||
        userDropdownRef.current?.contains(target) ||
        target.closest('.mantine-Combobox-dropdown') ||
        target.closest('.mantine-Popover-dropdown') ||
        target.closest('[class*="combobox"]') ||
        target.closest('[class*="dropdown"]')
      ) {
        return
      }
      setShowShare(false)
      setSelectedUsersToShare({})
      setSelectedOrder([])
      setShareSearch('')
      setShareMessage('')
      setOpenUserDropdown(null)
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [])

  const closeShare = () => {
    setShowShare(false)
    setSelectedUsersToShare({})
    setSelectedOrder([])
    setShareSearch('')
    setShareMessage('')
    setSigningModeOption(signingModeOptions[0])
    setOpenUserDropdown(null)
  }

  const handleToggleSelectUser = (user: any) => {
    const id = userKey(user)
    if (!id) return
    setSelectedUsersToShare((prev) => {
      const next = { ...prev }
      if (next[id]) {
        delete next[id]
      } else {
        next[id] = { permission: globalShareRole.id, user }
      }
      return next
    })
    setSelectedOrder((prev) => {
      if (prev.includes(id)) return prev.filter((entry) => entry !== id)
      return [...prev, id]
    })
    setShareSearch('')
  }

  const handleAddEmail = useCallback(() => {
    const val = shareSearch.trim().replace(/,$/, '')
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val)) return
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
    setSelectedOrder((prev) => (prev.includes(val) ? prev : [...prev, val]))
    setShareSearch('')
  }, [shareSearch, globalShareRole.id])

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

    const orderedIds = [
      ...selectedOrder.filter((id) => selectedUsersToShare[id]),
      ...Object.keys(selectedUsersToShare).filter(
        (id) => !selectedOrder.includes(id),
      ),
    ]

    const shares: FolderShareInvitePayload[] = []
    orderedIds.forEach((id) => {
      const entry = selectedUsersToShare[id]
      if (!entry) return
      const email = getEmail(entry.user)
      const role = entry.permission || globalShareRole.id
      if (email) {
        const kind = classifyRecipient(email, memberEmails, externalEmails)
        shares.push({
          action: roleAction(role),
          addToUserList:
            kind === 'new-user' && canAddUsers && pendingMeta[id]?.addToUserList
              ? true
              : undefined,
          email,
          expiresAtUtc: expiryToIso(
            pendingMeta[id]?.expiresAt || defaultGuestExpiry(),
          ),
          permission: role,
        })
      }
    })
    if (isEmail) {
      shares.push({
        action: roleAction(globalShareRole.id),
        email: shareSearch,
        permission: globalShareRole.id,
      })
    }

    const signShares = shares.filter(
      (share) => share.permission === 'Sign' || share.action === 2,
    )
    let meta: FolderShareMeta | undefined
    if (signShares.length === 1) {
      meta = { signingMode: 'single' }
    } else if (signShares.length > 1) {
      meta = {
        signingMode:
          signingModeOption.id === 'sequential' ? 'sequential' : 'multiple',
      }
    }

    setIsSharing(true)
    try {
      const shareResult = await onShare(shares, shareMessage, meta)
      if (shareResult === false) return

      setSharedUsers((prev) => {
        const next = new Set(prev)
        Object.keys(selectedUsersToShare).forEach((id) => next.add(id))
        if (selectedCount === 0 && isEmail) next.add(shareSearch)
        return next
      })
      closeShare()
      setPendingMeta({})
      queryClient.invalidateQueries({ queryKey: ['user-list'] })
      queryClient.invalidateQueries({ queryKey: sharesQueryKey })

      const signCount = signShares.length
      const viewCount = shares.length - signCount
      const defaultRoleMessage =
        signCount > 0 && viewCount === 0
          ? t`Sign request sent successfully`
          : signCount > 0 && viewCount > 0
            ? t`File shared and sign request sent successfully`
            : t`File shared successfully`

      const messageToDisplay =
        typeof shareResult === 'string' && shareResult.trim()
          ? shareResult
          : successMessage || defaultRoleMessage

      showToast({
        message: messageToDisplay,
        variant: 'success',
      })
    } finally {
      setIsSharing(false)
    }
  }

  const selectingSign =
    globalShareRole.id === 'Sign' ||
    Object.values(selectedUsersToShare).some(
      (entry) => entry.permission === 'Sign',
    )

  const signOrderIds = useMemo(
    () =>
      selectedOrder.filter(
        (id) => selectedUsersToShare[id]?.permission === 'Sign',
      ),
    [selectedOrder, selectedUsersToShare],
  )
  const isSequential = signingModeOption.id === 'sequential'

  const existingRoleOptions = useMemo(
    () => [
      { id: 'View', name: t`View only` },
      { id: 'Manage', name: t`Can edit` },
    ],
    [t],
  )

  const [busyShareIds, setBusyShareIds] = useState<string[]>([])
  const sharePeople = useMemo<SharePerson[]>(() => {
    const people: SharePerson[] = []
    const seen = new Set<string>()
    const me = (myEmail || '').toLowerCase()

    const owner = (rawUsers as any[]).find(
      (user) =>
        ownerUserId &&
        (String(user.userId) === String(ownerUserId) ||
          String(user.id) === String(ownerUserId).toLowerCase() ||
          String(user.value) === String(ownerUserId) ||
          String(user.loginName) === String(ownerUserId)),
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
        roleOptions: existingRoleOptions,
      })
    })

    // Sign requests sent from this view (not part of the share list): shown, not editable here.
    ;(sharedIds ? [...sharedIds] : []).forEach((entry) => {
      const email = String(entry)
      const lower = email.toLowerCase()
      if (!email.includes('@') || seen.has(lower)) return
      if ((sharedRoles?.[email] || sharedRoles?.[lower]) !== 'Sign') return
      seen.add(lower)
      const known = (rawUsers as any[]).find(
        (user) => getEmail(user).toLowerCase() === lower,
      )
      people.push({
        email,
        key: `signer:${lower}`,
        kind: classifyRecipient(email, memberEmails, externalEmails),
        name: known ? getDisplayName(known) : email.split('@')[0],
        readOnly: true,
        role: 'Sign',
        roleOptions: [{ id: 'Sign', name: t`Sign` }],
      })
    })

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
        roleOptions: shareRoleOptions.map((opt) => ({
          id: opt.id,
          name: opt.name,
        })),
      })
    })

    return people
  }, [
    existingRoleOptions,
    busyShareIds,
    existingShares,
    globalShareRole.id,
    memberEmails,
    myEmail,
    ownerUserId,
    pendingMeta,
    rawUsers,
    selectedUsersToShare,
    sharedIds,
    sharedRoles,
    shareRoleOptions,
    t,
  ])

  const withBusy = async (shareId: string, task: () => Promise<unknown>) => {
    setBusyShareIds((prev) => [...prev, shareId])
    try {
      await task()
    } finally {
      setBusyShareIds((prev) => prev.filter((id) => id !== shareId))
    }
  }
  /** Show the change at once; refetch only if the API call fails. */
  const patchShares = (
    shareId: string,
    patch: Partial<(typeof existingShares)[number]> | null,
  ) =>
    queryClient.setQueryData<typeof existingShares>(
      sharesQueryKey,
      (old = []) =>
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
      if (role === 'Sign') {
        setSelectedOrder((prev) => (prev.includes(id) ? prev : [...prev, id]))
      }
      return
    }
    if (!key.startsWith('share:')) return
    const shareId = key.slice('share:'.length)
    patchShares(shareId, { action: role === 'View' ? 0 : 1 })
    try {
      await withBusy(shareId, () =>
        updateItemShare(shareId, { action: role === 'View' ? 0 : 1 }),
      )
      showToast({ message: t`Access updated`, variant: 'success' })
    } catch (error) {
      queryClient.invalidateQueries({ queryKey: sharesQueryKey })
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
    const expiresAtUtc = expiryToIso(value)
    if (!key.startsWith('share:') || !expiresAtUtc) return
    patchShares(key.slice('share:'.length), { expiresAtUtc })
    try {
      await withBusy(key.slice('share:'.length), () =>
        updateItemShare(key.slice('share:'.length), { expiresAtUtc }),
      )
      showToast({ message: t`Expiry date updated`, variant: 'success' })
    } catch (error) {
      queryClient.invalidateQueries({ queryKey: sharesQueryKey })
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
      setSelectedOrder((prev) => prev.filter((entry) => entry !== id))
      return
    }
    if (!key.startsWith('share:')) return
    patchShares(key.slice('share:'.length), null)
    try {
      await withBusy(key.slice('share:'.length), () =>
        revokeItemShare(key.slice('share:'.length)),
      )
      showToast({ message: t`Access removed`, variant: 'success' })
    } catch (error) {
      queryClient.invalidateQueries({ queryKey: sharesQueryKey })
      showToast({
        message: shareErrorMessage(error, t`Failed to remove access`),
        variant: 'error',
      })
    }
  }

  const resolveSharedRole = (id: string, email: string) => {
    const byId = sharedRoles?.[id]
    const byEmail = email ? sharedRoles?.[email.toLowerCase()] : undefined
    return byId || byEmail || ''
  }

  return (
    <div className={cn('relative', className)} ref={shareRef}>
      <button
        aria-label={triggerLabel || t`Share`}
        data-view-only={triggerDisabled || undefined}
        disabled={triggerDisabled}
        type='button'
        className={cn(
          'box-border flex h-8 shrink-0 cursor-pointer items-center justify-center gap-2 rounded-md border text-[13px] font-semibold transition-all hover:shadow-sm active:scale-95',
          iconOnly ? 'w-8 px-0' : 'px-3.5',
          showShare
            ? 'border-[var(--primary-6)] bg-[var(--primary-1)] text-[var(--primary-9)]'
            : 'border-[var(--gray-3)] bg-surface text-[var(--gray-11)] hover:border-[var(--gray-5)] hover:text-[var(--gray-13)]',
          triggerDisabled &&
            'cursor-not-allowed opacity-50 hover:shadow-none active:scale-100',
          triggerClassName,
        )}
        onClick={() => {
          setShowShare(!showShare)
          setShareSearch('')
        }}
      >
        <Icon className='size-4' name='tabler:user-share' />
        {!iconOnly ? <span>{triggerLabel || t`Share`}</span> : null}
        {!iconOnly && sharedUsers.size > 0 ? (
          <span className='flex h-4 min-w-[16px] items-center justify-center rounded-full bg-[var(--primary-9)] px-1 text-[10px] font-bold text-white'>
            {sharedUsers.size}
          </span>
        ) : null}
      </button>

      {typeof document !== 'undefined'
        ? createPortal(
            <AnimatePresence>
              {showShare && panelPos ? (
                <motion.div
                  animate={{ opacity: 1, scale: 1, y: 0 }}
                  className='fixed z-[200] flex w-[360px] flex-col overflow-hidden rounded-xl border border-[var(--gray-3)] bg-surface shadow-2xl backdrop-blur-md'
                  exit={{ opacity: 0, scale: 0.95, y: 10 }}
                  initial={{ opacity: 0, scale: 0.95, y: 10 }}
                  ref={panelRef}
                  transition={{ duration: 0.15 }}
                  style={{
                    bottom: panelPos.bottom,
                    left: panelPos.left,
                    maxHeight: panelPos.maxHeight,
                    top: panelPos.top,
                  }}
                >
                  <div className='flex shrink-0 items-center justify-between border-b border-[var(--gray-2)] px-4 py-3'>
                    <div className='flex items-center gap-2'>
                      <Icon
                        className='size-4 text-[var(--primary-9)]'
                        name='tabler:user-share'
                      />
                      <span className='text-[13px] font-semibold text-[var(--gray-13)]'>
                        {title || t`Share`}
                      </span>
                    </div>
                    <button
                      className='flex cursor-pointer items-center justify-center rounded-md p-1 text-[var(--gray-8)] transition-all hover:bg-[var(--gray-2)] hover:text-[var(--gray-12)] active:scale-95'
                      type='button'
                      onClick={closeShare}
                    >
                      <Icon className='size-3.5' name='lucide:x' />
                    </button>
                  </div>

                  <div className='shrink-0 px-3 pt-3 pb-2'>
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
                              handleAddEmail()
                            }
                          }}
                        />
                      </div>

                      <div className='h-4 w-px shrink-0 bg-[var(--gray-3)]' />
                      <div className='relative shrink-0'>
                        <button
                          className='flex cursor-pointer items-center gap-1 rounded px-2 py-1 text-[13px] font-semibold text-[var(--gray-12)] transition-colors hover:bg-[var(--gray-2)]'
                          type='button'
                          onClick={() => setShowRoleDropdown(!showRoleDropdown)}
                        >
                          <Icon
                            className='size-3.5 text-[var(--primary-9)]'
                            name={roleIcon(globalShareRole)}
                          />
                          {globalShareRole.name}
                          <Icon
                            className='size-3.5 text-[var(--gray-9)]'
                            name='lucide:chevron-down'
                          />
                        </button>
                        {showRoleDropdown && (
                          <div className='absolute top-full right-0 z-[110] mt-1 min-w-[140px] overflow-visible rounded-lg border border-[var(--gray-3)] bg-surface py-1 shadow-lg'>
                            {shareRoleOptions.map((opt) => (
                              <button
                                className='flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-left transition-colors hover:bg-[var(--gray-2)]'
                                key={opt.id}
                                type='button'
                                onClick={() => {
                                  setGlobalShareRole(opt)
                                  setShowRoleDropdown(false)
                                }}
                              >
                                <Icon
                                  className='size-3.5 shrink-0 text-[var(--primary-9)]'
                                  name={roleIcon(opt)}
                                />
                                <span className='min-w-0 flex-1 text-[13px] font-semibold text-[var(--gray-13)]'>
                                  {opt.name}
                                </span>
                                {globalShareRole.id === opt.id ? (
                                  <Icon
                                    className='size-3.5 shrink-0 text-[var(--primary-9)]'
                                    name='lucide:check'
                                  />
                                ) : null}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className='ez-scrollbar min-h-0 flex-1 overflow-y-auto overscroll-contain'>
                    <div className='px-2 py-2'>
                      {showPressEnterPrompt && (
                        <button
                          className='group mb-2.5 flex w-full items-center gap-2.5 rounded-lg border border-[var(--primary-4)] bg-[var(--primary-1)]/40 p-2 text-left shadow-2xs transition-all hover:border-[var(--primary-6)] hover:bg-[var(--primary-2)]/60 active:scale-[0.99]'
                          type='button'
                          onClick={handleAddEmail}
                        >
                          <div className='flex size-7 shrink-0 items-center justify-center rounded-full bg-[var(--primary-3)] text-[var(--primary-9)] transition-colors group-hover:bg-[var(--primary-4)]'>
                            <Icon
                              className='size-3.5'
                              name='lucide:user-plus'
                            />
                          </div>
                          <div className='min-w-0 flex-1'>
                            <p className='truncate text-[13px] font-medium text-[var(--primary-11)]'>
                              {shareSearch.trim()}
                            </p>
                            <p className='text-[11px] text-[var(--gray-10)]'>
                              {t`Click or press Enter ↵`}
                            </p>
                          </div>
                        </button>
                      )}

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
                          roleOptions={shareRoleOptions.map((opt) => ({
                            id: opt.id,
                            name: opt.name,
                          }))}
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
                            .map((s) => s.user)
                            .filter(
                              (su) =>
                                !users.some(
                                  (u: any) => userKey(u) === userKey(su),
                                ),
                            ),
                        ]
                          .sort((a: any, b: any) => {
                            const aSelected = !!selectedUsersToShare[userKey(a)]
                            const bSelected = !!selectedUsersToShare[userKey(b)]
                            if (aSelected && !bSelected) return -1
                            if (!aSelected && bSelected) return 1
                            return 0
                          })
                          .map((user: any) => {
                            const id = userKey(user)
                            const name = getDisplayName(user)
                            const email = getEmail(user)
                            const initials = getInitials(user)
                            const avatarColor = getAvatarColor(email || name)
                            const isShared =
                              sharedUsers.has(id) ||
                              (email ? sharedUsers.has(email) : false) ||
                              (email
                                ? sharedUsers.has(email.toLowerCase())
                                : false)
                            const existingRole = resolveSharedRole(
                              id,
                              email.toLowerCase(),
                            )
                            const isSelectedToShare = !!selectedUsersToShare[id]
                            const selectedRole =
                              shareRoleOptions.find(
                                (opt) =>
                                  opt.id ===
                                  (selectedUsersToShare[id]?.permission ||
                                    globalShareRole.id),
                              ) || globalShareRole
                            const isOwner =
                              ownerUserId &&
                              (String(user.userId) === String(ownerUserId) ||
                                String(user.id) ===
                                  String(ownerUserId).toLowerCase() ||
                                String(user.value) === String(ownerUserId) ||
                                String(user.loginName) === String(ownerUserId))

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
                                <div
                                  className='flex min-w-0 flex-1 cursor-pointer items-center gap-3'
                                  onClick={() =>
                                    !isShared &&
                                    !isOwner &&
                                    handleToggleSelectUser(user)
                                  }
                                >
                                  {isOwner ? (
                                    <div
                                      className='flex w-5 shrink-0 items-center justify-center'
                                      title={t`Owner`}
                                    >
                                      <Icon
                                        className='size-4 text-[var(--primary-9)]'
                                        name='tabler:crown'
                                      />
                                    </div>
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

                                  <div
                                    className={cn(
                                      'flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[11px] font-bold shadow-sm',
                                      avatarColor,
                                    )}
                                  >
                                    {initials}
                                  </div>

                                  <div className='min-w-0 flex-1'>
                                    <p
                                      className='truncate text-[12px] font-semibold text-[var(--gray-13)]'
                                      title={name}
                                    >
                                      {name}
                                    </p>
                                    {email ? (
                                      <p
                                        className='truncate text-[11px] text-[var(--gray-9)]'
                                        title={email}
                                      >
                                        {email}
                                      </p>
                                    ) : null}
                                  </div>
                                </div>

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
                                    existingRole === 'Sign' ? (
                                      <span className='flex items-center gap-1 rounded-full border border-primary-4 bg-primary-2 px-2.5 py-0.5 text-[10px] font-semibold text-primary-10'>
                                        <Icon
                                          className='size-3'
                                          name='lucide:pen-line'
                                        />
                                        {t`Sign`}
                                      </span>
                                    ) : (
                                      <span className='flex items-center gap-1 rounded-full bg-[var(--green-2)] px-2.5 py-0.5 text-[10px] font-semibold text-[var(--green-9)]'>
                                        <Icon
                                          className='size-3'
                                          name='lucide:eye'
                                        />
                                        {t`View`}
                                      </span>
                                    )
                                  ) : isSelectedToShare ? (
                                    <div className='relative shrink-0'>
                                      <button
                                        className='flex cursor-pointer items-center gap-1 rounded-md border border-[var(--gray-3)] bg-surface px-2.5 py-1 text-[11px] font-semibold text-[var(--gray-12)] transition-colors hover:bg-[var(--gray-2)]'
                                        type='button'
                                        onClick={(event) => {
                                          const isOpen = openUserDropdown === id
                                          userDropdownAnchorRef.current = isOpen
                                            ? null
                                            : event.currentTarget
                                          setOpenUserDropdown(
                                            isOpen ? null : id,
                                          )
                                        }}
                                      >
                                        <Icon
                                          className='size-3 text-[var(--primary-9)]'
                                          name={roleIcon(selectedRole)}
                                        />
                                        {selectedRole.name}
                                        <Icon
                                          className='size-3 text-[var(--gray-9)]'
                                          name='lucide:chevron-down'
                                        />
                                      </button>
                                    </div>
                                  ) : null}
                                </div>
                              </div>
                            )
                          })
                      ) : showPressEnterPrompt ? null : (
                        <p className='px-3 py-6 text-center text-[12px] text-[var(--gray-9)]'>
                          {t`Search for people to share with`}
                        </p>
                      )}
                    </div>

                    {signOrderIds.length > 0 ? (
                      <div className='space-y-3 border-t border-[var(--gray-2)] px-3 py-3'>
                        <InputSegmentedControl
                          options={signingModeOptions}
                          value={
                            signingModeOptions.find(
                              (opt) => opt.id === signingModeOption.id,
                            ) || signingModeOptions[0]
                          }
                          onChange={(option) =>
                            setSigningModeOption({
                              id: String(option.id),
                              name: option.name,
                            })
                          }
                        />
                        <div className='flex items-center justify-between gap-2'>
                          <p className='text-[12px] font-semibold text-[var(--gray-10)]'>
                            {isSequential ? t`Signing order` : t`Signers`}
                          </p>
                          <p className='text-[11px] text-[var(--gray-9)]'>
                            {t`Drag to reorder`}
                          </p>
                        </div>
                        <SortableContainer
                          items={signOrderIds}
                          onItemsChange={(items) => {
                            setSelectedOrder((prev) => {
                              const nonSign = prev.filter(
                                (id) =>
                                  selectedUsersToShare[id]?.permission !==
                                  'Sign',
                              )
                              return [...nonSign, ...items]
                            })
                          }}
                        >
                          <div className='space-y-1.5'>
                            {signOrderIds.map((id, index) => {
                              const entry = selectedUsersToShare[id]
                              if (!entry) return null
                              const name = getDisplayName(entry.user)
                              const email = getEmail(entry.user)
                              return (
                                <SortableItem
                                  className='rounded-lg border border-[var(--gray-3)] bg-surface px-2 py-1.5'
                                  handlerPosition='before'
                                  id={id}
                                  key={id}
                                  trailing={
                                    <button
                                      aria-label={t`Remove signer`}
                                      className='inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[var(--red-9)] transition-colors hover:bg-[var(--red-2)]'
                                      type='button'
                                      onClick={() => {
                                        setSelectedUsersToShare((prev) => {
                                          const next = { ...prev }
                                          delete next[id]
                                          return next
                                        })
                                        setSelectedOrder((prev) =>
                                          prev.filter(
                                            (entryId) => entryId !== id,
                                          ),
                                        )
                                      }}
                                    >
                                      <Icon
                                        className='size-3.5'
                                        name='lucide:trash-2'
                                      />
                                    </button>
                                  }
                                >
                                  <div className='flex min-w-0 flex-1 items-center gap-2'>
                                    <span className='flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary-3 text-[11px] font-bold text-primary-11'>
                                      {index + 1}
                                    </span>
                                    <span className='min-w-0'>
                                      <span className='block truncate text-[12px] font-semibold text-[var(--gray-13)]'>
                                        {name}
                                      </span>
                                      {email ? (
                                        <span className='block truncate text-[11px] text-[var(--gray-9)]'>
                                          {email}
                                        </span>
                                      ) : null}
                                    </span>
                                  </div>
                                </SortableItem>
                              )
                            })}
                          </div>
                        </SortableContainer>
                      </div>
                    ) : null}
                  </div>

                  {(() => {
                    const isEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(
                      shareSearch,
                    )
                    const hasSelectedUsers =
                      Object.keys(selectedUsersToShare).length > 0
                    const showFooter =
                      hasSelectedUsers || shareSearch.length > 0
                    const canShare = hasSelectedUsers || isEmail

                    if (!showFooter) return null

                    return (
                      <div className='flex shrink-0 flex-col gap-2.5 border-t border-[var(--gray-2)] bg-surface p-3'>
                        <div
                          className='flex w-fit cursor-pointer items-center gap-2'
                          onClick={() => setSendNotification(!sendNotification)}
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
                        {sendNotification ? (
                          <textarea
                            className='w-full resize-none rounded-lg border border-[var(--gray-3)] bg-surface px-2.5 py-1.5 text-[12px] font-medium text-[var(--gray-13)] transition-all placeholder:text-[var(--gray-8)] focus:border-[var(--primary-5)] focus:ring-1 focus:ring-[var(--primary-4)] focus:outline-none'
                            placeholder={t`Add message (optional)`}
                            rows={2}
                            value={shareMessage}
                            onChange={(e) => setShareMessage(e.target.value)}
                          />
                        ) : null}
                        <button
                          disabled={!canShare || isSharing}
                          type='button'
                          className={cn(
                            'flex h-10 w-full items-center justify-center gap-2 rounded-[10px] text-[14px] font-semibold transition-all',
                            canShare && !isSharing
                              ? 'cursor-pointer bg-[var(--primary-9)] text-white shadow-sm hover:bg-[var(--primary-10)] hover:shadow-md active:scale-[0.98]'
                              : 'cursor-not-allowed bg-[var(--gray-3)] text-[var(--gray-8)]',
                          )}
                          onClick={() => void handleBulkShare()}
                        >
                          {isSharing
                            ? t`Sharing...`
                            : selectingSign
                              ? t`Send sign request`
                              : shareButtonLabel}
                        </button>
                      </div>
                    )
                  })()}
                </motion.div>
              ) : null}
            </AnimatePresence>,
            document.body,
          )
        : null}

      {typeof document !== 'undefined' &&
      showShare &&
      openUserDropdown &&
      userDropdownPos
        ? createPortal(
            <div
              className='fixed z-[210] overflow-hidden rounded-lg border border-[var(--gray-3)] bg-surface py-1 shadow-lg'
              ref={userDropdownRef}
              style={{
                left: userDropdownPos.left,
                minWidth: userDropdownPos.width,
                top: userDropdownPos.top,
              }}
            >
              {shareRoleOptions.map((opt) => (
                <button
                  className='flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-left transition-colors hover:bg-[var(--gray-2)]'
                  key={opt.id}
                  type='button'
                  onClick={() => {
                    const id = openUserDropdown
                    setSelectedUsersToShare((prev) => ({
                      ...prev,
                      [id]: { ...prev[id], permission: opt.id },
                    }))
                    if (opt.id === 'Sign') {
                      setSelectedOrder((prev) =>
                        prev.includes(id) ? prev : [...prev, id],
                      )
                    }
                    setOpenUserDropdown(null)
                  }}
                >
                  <Icon
                    className='size-3.5 shrink-0 text-[var(--primary-9)]'
                    name={roleIcon(opt)}
                  />
                  <span className='min-w-0 flex-1 text-[11px] font-semibold text-[var(--gray-13)]'>
                    {opt.name}
                  </span>
                  {(selectedUsersToShare[openUserDropdown]?.permission ||
                    globalShareRole.id) === opt.id ? (
                    <Icon
                      className='size-3.5 shrink-0 text-[var(--primary-9)]'
                      name='lucide:check'
                    />
                  ) : null}
                </button>
              ))}
            </div>,
            document.body,
          )
        : null}
    </div>
  )
}
