import type { ReactNode } from 'react'
import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import type { StageTrailItem } from '@/pages/requests/utils/workflow.utils'
import type { PortalConfig } from '@/pages/settings/helpers/portalConfigStorage'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import Icon from '@/components/base/icon/Icon'
import Tooltip from '@/components/base/Tooltip'
import { AnimateFadeIn } from '@/components/common/animations'
import {
  ACTION_BORDER_CLASS,
  getActionIcon,
  resolveActionColor,
} from '@/pages/requests/components/request/components/actionButtonStyle'
import StageTrail from '@/pages/requests/components/request/components/StageTrail'
import cn from '@/utils/cn'
import type { DraftSaveStatus } from '../hooks/usePortalDraftAutoSave'
import {
  PORTAL_SECTION_ATTACHMENTS,
  PORTAL_SECTION_COMMENTS,
  PORTAL_SECTION_HISTORY,
  scrollToPortalSection,
} from '../helpers/portalDetail'
import {
  isDarkHeaderColor,
  isPortalHeaderColor,
} from '../helpers/portalHeaderTheme'
import PortalBackButton from './PortalBackButton'

/** Request-level info for the wizard / detail header. */
export type PortalHeaderInfo = {
  /** Available Budget (or master Budget); null when the workflow has none. */
  budget: string | null
  stageTrail: StageTrailItem[]
}

type PortalDetailHeader = {
  acting?: boolean
  actions?: { label: string; value: string }[]
  attachmentCount?: number
  commentCount?: number
  requestNo: string
  status: string
  statusClassName: string
  onAction?: (value: string) => void
  onBack: () => void
}

type PortalShellProps = {
  children: ReactNode
  detail?: PortalDetailHeader | null
  email: string
  fill?: boolean
  headerInfo?: PortalHeaderInfo | null
  portal: PortalConfig
  wizard?: PortalWizardHeader | null
  onSignOut: () => void
}

type PortalWizardHeader = {
  attachmentCount?: number
  canSubmit: boolean
  commentCount?: number
  // Auto-save state of this new submission (draft icon in the top bar)
  draftStatus?: DraftSaveStatus
  // Attachments / Comments shortcuts: only for form-initiated workflows
  showSectionButtons?: boolean
  stageLabel?: string
  submitLabel?: string
  submitting: boolean
  title: string
  // Missing = no Back button (New Submission Only portals)
  onCancel?: () => void
  // Missing = nothing to discard yet
  onDiscard?: () => Promise<void>
  // Opens Attachments / Comments in the side drawer (instead of scrolling)
  onOpenPanel?: (panel: 'attachments' | 'comments') => void
  onSubmit: () => void
}

export default function PortalShell({
  children,
  detail,
  email,
  fill = false,
  headerInfo,
  portal,
  wizard,
  onSignOut,
}: PortalShellProps) {
  const { t } = useLingui()
  const [confirmingDiscard, setConfirmingDiscard] = useState(false)
  // Leaving the form (Back) drops the question, so it is not open next time
  if (confirmingDiscard && !wizard?.onDiscard) setConfirmingDiscard(false)
  const brandName =
    portal.branding?.brandName?.trim() || portal.name || 'EZOFIS'
  const contentWidth = fill ? 'w-full' : 'max-w-6xl'
  // Portal Configuration → Branding: bar color, logo + portal name
  const headerColor = isPortalHeaderColor(portal.branding?.headerColor)
    ? portal.branding.headerColor
    : ''
  // Banner text color: the one chosen, else white on a dark banner
  const headerTextColor = isPortalHeaderColor(portal.branding?.headerTextColor)
    ? portal.branding.headerTextColor
    : headerColor && isDarkHeaderColor(headerColor)
      ? '#ffffff'
      : ''
  const onDark = Boolean(headerTextColor)
  const headerLogo = portal.branding?.headerLogo || ''
  const portalTitle = portal.name?.trim() || brandName

  return (
    <div
      className={cn(
        // Phones: soft secondary tint behind the floating white cards.
        'flex flex-col bg-gray-2 max-md:bg-secondary-2',
        fill ? 'h-svh overflow-hidden' : 'min-h-svh',
      )}
    >
      {/* Header stays pinned while the page scrolls (respects the notch). */}
      <AnimateFadeIn className={cn('shrink-0', !fill && 'sticky top-0 z-30')}>
        <header
          className={cn(
            'flex min-h-14 items-center border-b px-4 pt-[max(0.5rem,env(safe-area-inset-top))] pb-2 sm:px-6 sm:py-3 lg:px-8',
            headerColor
              ? 'border-transparent'
              : 'border-gray-4 bg-surface/95 backdrop-blur',
          )}
          style={{
            ...(headerColor ? { backgroundColor: headerColor } : {}),
            ...(headerTextColor ? { color: headerTextColor } : {}),
          }}
        >
          {/* Full width on every view, as on the request pages */}
          <div className='mx-auto flex w-full items-center justify-between gap-3'>
            {/* The portal's own logo (if any) and name; never the EZOFIS mark */}
            <div className='flex min-w-0 items-center gap-3'>
              {headerLogo ? (
                <img
                  alt=''
                  className='h-9 w-auto max-w-40 shrink-0 object-contain object-left'
                  src={headerLogo}
                />
              ) : null}
              <span
                className={cn(
                  'truncate text-15 font-semibold',
                  onDark ? 'text-inherit' : 'text-gray-13',
                )}
              >
                {portalTitle}
              </span>
            </div>
            <div className='flex min-w-0 items-center gap-2 sm:gap-3'>
              <span
                className={cn(
                  'hidden min-w-0 items-center gap-2 text-13 sm:inline-flex',
                  onDark ? 'text-inherit opacity-85' : 'text-gray-10',
                )}
              >
                <Icon
                  name='lucide:user'
                  className={cn(
                    'size-4 shrink-0',
                    onDark ? 'text-inherit opacity-70' : 'text-gray-9',
                  )}
                />
                <span className='truncate'>{email}</span>
              </span>
              {/* Phones: avatar initial + icon-only sign out (44px target). */}
              <span
                aria-label={email}
                className='flex size-9 shrink-0 items-center justify-center rounded-full bg-primary-3 text-13 font-semibold text-primary-11 uppercase sm:hidden'
                role='img'
                title={email}
              >
                {email.trim().charAt(0) || '?'}
              </span>
              <IconButton
                ariaLabel={t`Sign out`}
                className={cn('size-11 sm:hidden', onDark && '!text-inherit')}
                color='gray'
                icon='lucide:log-out'
                size='md'
                variant='ghost'
                onClick={onSignOut}
              />
              <Button
                color='gray'
                icon='lucide:log-out'
                label={t`Sign out`}
                size='sm'
                variant='outline'
                className={cn(
                  'max-sm:hidden',
                  onDark &&
                    '!border-current/40 !bg-transparent !text-inherit hover:!bg-current/10',
                )}
                onClick={onSignOut}
              />
            </div>
          </div>
        </header>

        {wizard ? (
          <div className='border-b border-gray-4 bg-surface px-4 py-3 sm:px-6 lg:px-8'>
            <div
              className={cn(
                // Three columns so the stage trail sits in the screen's centre
                'mx-auto grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3',
                contentWidth,
              )}
            >
              <div className='flex min-w-0 items-center gap-3'>
                {wizard.onCancel ? (
                  <PortalBackButton label={t`Back`} onClick={wizard.onCancel} />
                ) : null}
                {/* The current stage (the workflow's start step), falling
                    back to the workflow name */}
                <h1
                  className='min-w-0 truncate text-15 font-semibold text-gray-13'
                  title={wizard.stageLabel ? wizard.title : undefined}
                >
                  {wizard.stageLabel || wizard.title}
                </h1>
              </div>
              <div className='hidden min-w-0 items-center justify-center md:flex'>
                {headerInfo?.stageTrail.length ? (
                  <StageTrail items={headerInfo.stageTrail} />
                ) : null}
              </div>
              <div className='col-start-3 flex shrink-0 items-center justify-end gap-2 sm:gap-3'>
                {confirmingDiscard && wizard.onDiscard ? (
                  <PortalDiscardConfirm
                    onClose={() => setConfirmingDiscard(false)}
                    onDiscard={wizard.onDiscard}
                  />
                ) : (
                  <>
                    <PortalBudget value={headerInfo?.budget} />
                    <PortalDraftIndicator status={wizard.draftStatus} />
                    {wizard.onDiscard ? (
                      <Tooltip content={t`Discard draft`} position='bottom'>
                        <IconButton
                          ariaLabel={t`Discard draft`}
                          className='shrink-0'
                          color='gray'
                          icon='lucide:trash-2'
                          size='md'
                          variant='ghost'
                          onClick={() => setConfirmingDiscard(true)}
                        />
                      </Tooltip>
                    ) : null}
                    {wizard.showSectionButtons ? (
                      <PortalSectionButtons
                        attachmentCount={wizard.attachmentCount}
                        commentCount={wizard.commentCount}
                        onOpen={wizard.onOpenPanel}
                      />
                    ) : null}
                    <Button
                      className='shrink-0 rounded-lg'
                      disabled={!wizard.canSubmit}
                      label={wizard.submitLabel || t`Submit`}
                      loading={wizard.submitting}
                      onClick={wizard.onSubmit}
                    />
                  </>
                )}
              </div>
            </div>
          </div>
        ) : detail ? (
          <div className='border-b border-gray-4 bg-surface px-4 py-3 sm:px-6 lg:px-8'>
            {/* Phones: actions wrap onto their own row instead of overflowing. */}
            <div
              className={cn(
                'relative mx-auto flex flex-wrap items-center justify-between gap-x-3 gap-y-2',
                contentWidth,
              )}
            >
              <div className='flex min-w-0 flex-1 items-center gap-2 sm:gap-3'>
                <PortalBackButton label={t`Back`} onClick={detail.onBack} />
                <h1 className='min-w-0 truncate text-15 font-semibold text-gray-13'>
                  {detail.requestNo}
                </h1>
                {detail.status ? (
                  <span
                    className={cn(
                      'inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-12 font-medium',
                      detail.statusClassName,
                    )}
                  >
                    <span className='size-1.5 rounded-full bg-current' />
                    {detail.status}
                  </span>
                ) : null}
              </div>
              {headerInfo?.stageTrail.length ? (
                // Centred on the screen, whatever sits left and right of it
                <div className='pointer-events-none absolute inset-x-0 hidden items-center justify-center lg:flex'>
                  <div className='pointer-events-auto max-w-[40%] min-w-0'>
                    <StageTrail items={headerInfo.stageTrail} />
                  </div>
                </div>
              ) : null}
              {/* Budget + section shortcuts stay on the request-number row,
                  even on phones */}
              <div className='flex shrink-0 items-center gap-1.5 sm:gap-3'>
                <PortalBudget value={headerInfo?.budget} />
                <PortalSectionButtons
                  attachmentCount={detail.attachmentCount}
                  commentCount={detail.commentCount}
                  showHistory
                />
              </div>
              {/* Review actions: inline from sm, their own row on phones */}
              {detail.actions?.length ? (
                <div className='flex shrink-0 flex-wrap items-center gap-2 max-sm:w-full max-sm:justify-end'>
                  {(detail.actions || []).map((action) => {
                    // Same look as the buttons on the request page
                    const color = resolveActionColor(action)
                    return (
                      <Button
                        color={color}
                        icon={getActionIcon(action.label)}
                        iconClass='size-4'
                        key={action.value}
                        label={action.label}
                        loading={Boolean(detail.acting)}
                        variant='subtle'
                        className={cn(
                          ACTION_BORDER_CLASS[color],
                          'h-8 justify-center rounded-lg px-3.5 text-[13px] font-semibold',
                        )}
                        onClick={() => detail.onAction?.(action.value)}
                      />
                    )
                  })}
                </div>
              ) : null}
            </div>
          </div>
        ) : null}
      </AnimateFadeIn>

      <main
        className={cn(
          'mx-auto flex w-full flex-1 flex-col',
          fill
            ? 'min-h-0 overflow-hidden'
            : 'max-w-6xl px-4 py-5 sm:px-6 sm:py-8 lg:px-8',
        )}
      >
        {fill ? (
          <div className='flex min-h-0 flex-1 flex-col'>{children}</div>
        ) : (
          children
        )}
      </main>
    </div>
  )
}

/** Budget block, like the request page header's. */
function PortalBudget({ value }: { value?: string | null }) {
  const { t } = useLingui()
  const raw = String(value ?? '').trim()
  if (!raw) return null
  const amount = Number(raw.replace(/[^0-9.-]/g, ''))
  const isAmount =
    /\d/.test(raw) && Number.isFinite(amount) && !/[a-z]/i.test(raw)
  return (
    <div className='flex shrink-0 flex-col border-r border-gray-3 pr-2 text-right sm:pr-3'>
      <span className='mb-1 text-[10px] leading-none font-semibold whitespace-nowrap text-gray-11'>
        {t`Budget`}
      </span>
      <span className='text-13 leading-tight font-semibold whitespace-nowrap text-primary-9'>
        {isAmount
          ? `$ ${amount.toLocaleString(undefined, {
              maximumFractionDigits: 2,
              minimumFractionDigits: 2,
            })}`
          : raw}
      </span>
    </div>
  )
}

// Discarding cannot be undone, so it asks once, in place
function PortalDiscardConfirm({
  onClose,
  onDiscard,
}: {
  onClose: () => void
  onDiscard: () => Promise<void>
}) {
  const { t } = useLingui()
  const [discarding, setDiscarding] = useState(false)

  const discard = async () => {
    setDiscarding(true)
    try {
      await onDiscard()
    } finally {
      onClose()
    }
  }

  return (
    <div className='animate-in fade-in flex shrink-0 items-center gap-1.5'>
      <Button
        color='gray'
        disabled={discarding}
        label={t`Keep`}
        size='sm'
        variant='outline'
        onClick={onClose}
      />
      <Button
        color='red'
        label={t`Discard`}
        loading={discarding}
        size='sm'
        onClick={() => void discard()}
      />
    </div>
  )
}

// "Draft" badge beside Attachments: it stays orange while the request is a
// draft (saving and saved included), and turns red only when saving fails.
// The tooltip spells out the auto-save state.
function PortalDraftIndicator({ status }: { status?: DraftSaveStatus }) {
  const { t } = useLingui()
  if (!status) return null
  const draftBadge = 'bg-orange-3 text-orange-11'
  const view = {
    error: {
      badge: 'bg-red-3 text-red-11',
      text: t`Couldn't save your draft. Retrying…`,
    },
    idle: {
      badge: draftBadge,
      text: t`Draft`,
    },
    saved: {
      badge: draftBadge,
      text: t`Draft saved`,
    },
    saving: {
      badge: draftBadge,
      text: t`Saving draft…`,
    },
  }[status]
  return (
    <Tooltip content={view.text} position='bottom'>
      <span
        aria-label={view.text}
        aria-live='polite'
        role='status'
        className={cn(
          'animate-in fade-in inline-flex h-6 shrink-0 cursor-default items-center rounded-full px-2.5 text-11 font-semibold tracking-wide uppercase transition-colors',
          view.badge,
        )}
      >
        {t`Draft`}
      </span>
    </Tooltip>
  )
}

// Attachments / Comments (and, on a ticket, History) shortcuts beside the
// header actions, as in the in-app new request header: each scrolls to its
// section, Attachments and Comments with their counts.
function PortalSectionButtons({
  attachmentCount = 0,
  commentCount = 0,
  showHistory = false,
  onOpen,
}: {
  attachmentCount?: number
  commentCount?: number
  showHistory?: boolean
  onOpen?: (panel: 'attachments' | 'comments') => void
}) {
  const { t } = useLingui()
  const buttons = [
    {
      count: attachmentCount,
      icon: 'tabler:paperclip',
      id: PORTAL_SECTION_ATTACHMENTS,
      label: t`Attachments`,
    },
    {
      count: commentCount,
      icon: 'tabler:message-circle',
      id: PORTAL_SECTION_COMMENTS,
      label: t`Comments`,
    },
    ...(showHistory
      ? [
          {
            count: 0,
            icon: 'tabler:history',
            id: PORTAL_SECTION_HISTORY,
            label: t`History`,
          },
        ]
      : []),
  ]
  return (
    <div className='flex shrink-0 items-center gap-0.5 sm:gap-1'>
      {buttons.map((button) => (
        <Tooltip content={button.label} key={button.id} position='bottom'>
          <button
            aria-label={button.label}
            className='relative flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-gray-10 transition-all hover:bg-gray-3 hover:text-gray-12 active:scale-95 active:bg-gray-4 sm:size-9'
            type='button'
            onClick={() => {
              if (onOpen && button.id === PORTAL_SECTION_ATTACHMENTS) {
                onOpen('attachments')
              } else if (onOpen && button.id === PORTAL_SECTION_COMMENTS) {
                onOpen('comments')
              } else {
                scrollToPortalSection(button.id)
              }
            }}
          >
            <Icon className='size-4.5' name={button.icon} />
            {button.count > 0 ? (
              <span className='animate-in zoom-in-50 absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary-9 px-1 text-[10px] font-bold text-text-on-accent'>
                {button.count}
              </span>
            ) : null}
          </button>
        </Tooltip>
      ))}
    </div>
  )
}
