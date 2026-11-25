import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import authApiV6 from '@/api/v6/auth'
import IconButton from '@/components/base/button/IconButton'
import Icon from '@/components/base/icon/Icon'
import { AnimateFadeIn } from '@/components/common/animations'
import useShareGuest from '@/hooks/useShareGuest'
import { resolveShareContext } from '@/pages/folders/utils/shareContextStorage'
import authUserStore from '@/stores/authUserStore'

type ShareKind = 'dashboard' | 'file' | 'folder' | 'report' | 'request'

type SharePreview = {
  fileName?: string
  repositoryName?: string
  shareKind?: string
  sourceOrganizationName?: string
  workflowInstanceId?: string
}

const DISMISS_KEY = 'ezofis.shareGuestBanner.dismissed'

const ICONS: Record<ShareKind, string> = {
  dashboard: 'tabler:layout-dashboard',
  file: 'tabler:file-text',
  folder: 'tabler:folder-share',
  report: 'tabler:report-analytics',
  request: 'tabler:checklist',
}

const readDismissed = (token: string) => {
  try {
    return sessionStorage.getItem(DISMISS_KEY) === token
  } catch {
    return false
  }
}

/**
 * Shared-link pages, external guests only: says what was shared and by whom, and invites the guest to try EZOFIS
 * for their own team. Colleagues from the same tenant never see it.
 */
const ShareGuestBanner = () => {
  const { t } = useLingui()
  const { goToSignUp, isExternalGuest } = useShareGuest()
  const shareContext = authUserStore((state) => state.shareContext)
  const context = resolveShareContext(shareContext)
  const shareToken = context?.shareToken || ''
  const [dismissed, setDismissed] = useState(() => readDismissed(shareToken))

  const { data: preview } = useQuery({
    enabled: isExternalGuest && Boolean(shareToken),
    queryKey: ['share-preview', shareToken],
    retry: false,
    staleTime: 10 * 60 * 1000,
    queryFn: async () => {
      const res = await authApiV6.getSharePreview(shareToken)
      return (res.data || null) as null | SharePreview
    },
  })

  if (!isExternalGuest || !shareToken || dismissed) return null

  const kind: ShareKind =
    context?.workflowInstanceId || preview?.workflowInstanceId
      ? 'request'
      : context?.resourceType === 'report'
        ? 'report'
        : context?.resourceType === 'dashboard' ||
            preview?.shareKind === 'Dashboard'
          ? 'dashboard'
          : preview?.shareKind === 'Filter'
            ? 'folder'
            : 'file'

  const org = preview?.sourceOrganizationName?.trim() || t`A team`
  const fileName = preview?.fileName?.trim() || t`a file`
  const folderName = preview?.repositoryName?.trim() || ''

  const content: Record<ShareKind, { message: string; title: string }> = {
    dashboard: {
      message: t`Track your own workflows and documents with live dashboards.`,
      title: t`${org} shared a dashboard with you.`,
    },
    file: {
      message: t`Store, review and e-sign your own documents with versions and a full audit trail.`,
      title: t`${org} shared ${fileName} with you.`,
    },
    folder: {
      message: t`Organize, search and share your company's documents in secure folders.`,
      title: folderName
        ? t`${org} shared the ${folderName} folder with you.`
        : t`${org} shared a folder with you.`,
    },
    report: {
      message: t`Build reports on your own data, or let AI create them for you.`,
      title: t`${org} shared a report with you.`,
    },
    request: {
      message: t`Run approvals, SLAs and AI checks like this for your own team.`,
      title: t`${org} shared a workflow request with you.`,
    },
  }

  const dismiss = () => {
    setDismissed(true)
    try {
      sessionStorage.setItem(DISMISS_KEY, shareToken)
    } catch {
      // ignore
    }
  }

  return (
    <AnimateFadeIn className='flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-gray-3 bg-gradient-to-r from-primary-2 to-transparent px-4 py-2.5'>
      <span className='flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary-3 text-primary-11'>
        <Icon className='size-5' name={ICONS[kind]} />
      </span>
      <div className='min-w-0 flex-1'>
        <p className='truncate text-13/5 font-semibold text-gray-12'>
          {content[kind].title}
        </p>
        <p className='text-12/5 text-gray-11'>{content[kind].message}</p>
      </div>
      <div className='flex shrink-0 items-center gap-2'>
        <button
          className='group flex items-center gap-1.5 rounded-md px-2 py-1 text-13 font-semibold text-primary-11 transition hover:bg-primary-3 hover:text-primary-12 active:scale-[0.98]'
          type='button'
          onClick={goToSignUp}
        >
          <Icon
            className='size-4'
            name='tabler:sparkles'
            variant='outline-purple'
          />
          {t`Get your own workspace`}
          <Icon
            className='size-4 transition-transform group-hover:translate-x-0.5'
            name='tabler:arrow-right'
          />
        </button>
        <IconButton
          ariaLabel={t`Hide`}
          color='gray'
          icon='tabler:x'
          size='sm'
          variant='ghost'
          onClick={dismiss}
        />
      </div>
    </AnimateFadeIn>
  )
}

ShareGuestBanner.displayName = 'ShareGuestBanner'
export default ShareGuestBanner
