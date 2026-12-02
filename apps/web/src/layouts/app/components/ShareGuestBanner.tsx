import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import authApiV6 from '@/api/v6/auth'
import ShareAccessBanner from '@/components/common/ShareAccessBanner'
import useIsGuestShare from '@/hooks/useIsGuestShare'
import { resolveShareContext } from '@/pages/folders/utils/shareContextStorage'
import authUserStore from '@/stores/authUserStore'

type ShareKind = 'dashboard' | 'file' | 'folder' | 'report' | 'request'

type SharePreview = {
  action?: number
  expiresAtUtc?: string
  sharedByEmail?: string
  sharedByName?: string
  shareKind?: string
  sourceOrganizationName?: string
  workflowInstanceId?: string
}

const DISMISS_KEY = 'ezofis.shareGuestBanner.dismissed'

const readDismissed = (token: string) => {
  try {
    return sessionStorage.getItem(DISMISS_KEY) === token
  } catch {
    return false
  }
}

/**
 * Shared-link pages (new and existing users): what was shared, who shared it, and the access the recipient has.
 * The "Explore EZOFIS AI Agents" call to action for new guests sits in the top bar (ShareSignUpButton).
 */
const ShareGuestBanner = () => {
  const { t } = useLingui()
  const isGuestShare = useIsGuestShare()
  const shareContext = authUserStore((state) => state.shareContext)
  const context = resolveShareContext(shareContext)
  const shareToken = context?.shareToken || ''
  const [dismissed, setDismissed] = useState(() => readDismissed(shareToken))

  const { data: preview } = useQuery({
    enabled: isGuestShare && Boolean(shareToken),
    queryKey: ['share-preview', shareToken],
    retry: false,
    staleTime: 10 * 60 * 1000,
    queryFn: async () => {
      const res = await authApiV6.getSharePreview(shareToken)
      return (res.data || null) as null | SharePreview
    },
  })

  if (!isGuestShare || !shareToken || dismissed || !preview) return null

  const kind: ShareKind =
    context?.workflowInstanceId || preview.workflowInstanceId
      ? 'request'
      : context?.resourceType === 'report'
        ? 'report'
        : context?.resourceType === 'dashboard' ||
            preview.shareKind === 'Dashboard'
          ? 'dashboard'
          : preview.shareKind === 'Filter'
            ? 'folder'
            : 'file'

  const canAct = Number(preview.action ?? context?.action ?? 0) !== 0
  const org = preview.sourceOrganizationName?.trim() || t`EZOFIS`

  const viewOnlyTitles: Record<ShareKind, string> = {
    dashboard: t`For your reference: Dashboard shared by ${org}`,
    file: t`For your reference: Document shared by ${org}`,
    folder: t`For your reference: Folder shared by ${org}`,
    report: t`For your reference: Report shared by ${org}`,
    request: t`For your reference: Workflow request shared by ${org}`,
  }

  const title = !canAct
    ? viewOnlyTitles[kind]
    : kind === 'request'
      ? t`Action required: Approval request from ${org}`
      : t`Shared with you: Document from ${org}`

  const access = !canAct
    ? t`View only`
    : kind === 'request'
      ? t`View and act`
      : t`View and edit`

  const dismiss = () => {
    setDismissed(true)
    try {
      sessionStorage.setItem(DISMISS_KEY, shareToken)
    } catch {
      // ignore
    }
  }

  return (
    <ShareAccessBanner
      access={access}
      expiresAtUtc={preview.expiresAtUtc}
      organizationName={preview.sourceOrganizationName}
      sharedByEmail={preview.sharedByEmail}
      sharedByName={preview.sharedByName}
      title={title}
      onDismiss={dismiss}
    />
  )
}

ShareGuestBanner.displayName = 'ShareGuestBanner'
export default ShareGuestBanner
