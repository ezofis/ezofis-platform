import type { ReactNode } from 'react'
import { useLingui } from '@lingui/react/macro'
import type { StageTrailItem } from '@/pages/requests/utils/workflow.utils'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import Icon from '@/components/base/icon/Icon'
import Tooltip from '@/components/base/Tooltip'
import usePlaygroundStore from '@/stores/usePlaygroundStore'
import cn from '@/utils/cn'
import {
  ACTION_BORDER_CLASS,
  getActionIcon,
  resolveActionColor,
} from '../actionButtonStyle'
import StageTrail from '../StageTrail'

interface Props {
  activePanel?: SidePanel | null
  attachmentCount?: number
  badge?: string
  /** Master form "Remaining Budget" for the request's lookup values. */
  budget?: string | null
  commentCount?: number
  /** Extra buttons shown before the panel icons (e.g. Initiate sub-workflow). */
  extraActions?: ReactNode
  isSubmitDisabled?: boolean
  isSubmitting?: boolean
  /** The action pressed, to show which button is working. */
  pickedAction?: string
  /** Workflow steps (previous / current / next), shown in the header. */
  stageTrail?: StageTrailItem[]
  /** The first step's buttons; with none, a single Submit. */
  submitActions?: { color?: string; label: string }[]
  title?: string
  onClose: () => void
  onSubmit?: (action?: string) => void
  onTogglePanel?: (panel: SidePanel) => void
}

type SidePanel = 'attachments' | 'comments'

const Header = ({
  activePanel,
  attachmentCount = 0,
  badge,
  budget,
  commentCount = 0,
  extraActions,
  isSubmitDisabled,
  isSubmitting,
  pickedAction,
  stageTrail = [],
  submitActions = [],
  title,
  onClose,
  onSubmit,
  onTogglePanel,
}: Props) => {
  const { t } = useLingui()
  const isPlaygroundOpen = usePlaygroundStore((state) => state.isOpen)
  const openPlayground = usePlaygroundStore((state) => state.open)
  const closePlayground = usePlaygroundStore((state) => state.close)

  const panelButtons: {
    count: number
    icon: string
    id: SidePanel
    label: string
  }[] = [
    {
      count: attachmentCount,
      icon: 'tabler:paperclip',
      id: 'attachments',
      label: t`Attachments`,
    },
    {
      count: commentCount,
      icon: 'tabler:message-circle',
      id: 'comments',
      label: t`Comments`,
    },
  ]

  return (
    <div className='flex h-13 items-center justify-between gap-3 border-b border-gray-3 bg-gradient-to-b from-gray-1 to-gray-2 px-4'>
      {/* Left and right groups take equal width (never narrower than their
          content), so the stage trail between them is centred on the header. */}
      <div className='flex min-w-fit flex-1 basis-0 items-center gap-1.5'>
        <IconButton
          aria-label={t`Back`}
          className='-ml-2'
          color='gray'
          variant='ghost'
          onClick={onClose}
        >
          <Icon className='size-4 text-gray-10' name='tabler:arrow-left' />
        </IconButton>

        <div className='flex items-center gap-2'>
          <h1 className='m-0 text-15 font-semibold text-gray-13'>
            {title ?? t`New Submission`}
          </h1>

          {badge ? (
            <span className='rounded-full bg-[var(--primary-2)] px-2 py-0.5 text-12 font-semibold text-[var(--primary-11)]'>
              {badge}
            </span>
          ) : null}
        </div>
      </div>

      {/* Same compact stage trail as the request details header. */}
      {stageTrail.length > 0 ? (
        <div className='hidden min-w-0 shrink items-center justify-center md:flex'>
          <StageTrail items={stageTrail} />
        </div>
      ) : null}

      <div className='flex min-w-fit flex-1 basis-0 items-center justify-end gap-1'>
        {(() => {
          const raw = String(budget ?? '').trim()
          if (!raw) return null
          const amount = Number(raw.replace(/[^0-9.-]/g, ''))
          const isAmount =
            /\d/.test(raw) && Number.isFinite(amount) && !/[a-z]/i.test(raw)
          return (
            <div className='mr-2 flex shrink-0 flex-col border-r border-gray-3 pr-3 text-right'>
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
        })()}
        {/* <Tooltip content={t`Console / Workflow API`} position='bottom'>
          <button
            aria-label={t`Console`}
            type='button'
            className={cn(
              'relative flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-md transition-all hover:bg-gray-3 active:scale-95',
              isPlaygroundOpen
                ? 'bg-[var(--primary-2)] text-[var(--primary-11)]'
                : 'text-gray-10',
            )}
            onClick={() => {
              if (isPlaygroundOpen) {
                closePlayground()
              } else {
                openPlayground()
              }
            }}
          >
            <Icon className='size-4' name='tabler:terminal-2' />
          </button>
        </Tooltip> */}

        {extraActions ? <div className='mr-1'>{extraActions}</div> : null}

        {onTogglePanel &&
          panelButtons.map((panel) => (
            <Tooltip content={panel.label} key={panel.id} position='bottom'>
              <button
                aria-label={panel.label}
                type='button'
                className={cn(
                  'relative flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-md transition-all hover:bg-gray-3 active:scale-95',
                  activePanel === panel.id
                    ? 'bg-[var(--primary-2)] text-[var(--primary-11)]'
                    : 'text-gray-10',
                )}
                onClick={() => onTogglePanel(panel.id)}
              >
                <Icon className='size-4' name={panel.icon} />
                {panel.count > 0 && (
                  <span className='absolute -top-1 -right-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-[var(--primary-9)] px-1 text-[10px] font-bold text-white'>
                    {panel.count}
                  </span>
                )}
              </button>
            </Tooltip>
          ))}

        {onSubmit && submitActions.length > 0 && (
          <div
            className={cn(
              'flex flex-wrap items-center gap-2',
              onTogglePanel && 'ml-2 border-l border-gray-3 pl-3',
            )}
          >
            {submitActions.map((action) => {
              const color = resolveActionColor(action)
              return (
                <Button
                  color={color}
                  disabled={isSubmitDisabled || isSubmitting}
                  icon={getActionIcon(action.label)}
                  iconClass='size-4'
                  key={action.label}
                  label={action.label}
                  loading={isSubmitting && pickedAction === action.label}
                  size='md'
                  variant='subtle'
                  className={cn(
                    ACTION_BORDER_CLASS[color],
                    'h-8 justify-center rounded-lg px-3.5 text-[13px] font-semibold',
                    isSubmitDisabled && 'cursor-not-allowed opacity-50',
                  )}
                  onClick={() => onSubmit(action.label)}
                />
              )
            })}
          </div>
        )}

        {onSubmit && submitActions.length === 0 && (
          // Divider between the panel icons and the primary action.
          <div
            className={cn(
              'flex items-center',
              onTogglePanel && 'ml-2 border-l border-gray-3 pl-3',
            )}
          >
            <button
              aria-label={t`Submit`}
              disabled={isSubmitDisabled || isSubmitting}
              type='button'
              className={cn(
                'inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-md bg-[var(--primary-9)] px-3 text-white shadow-sm transition-all duration-200 hover:bg-[var(--primary-10)] hover:shadow-md active:scale-95 disabled:cursor-not-allowed disabled:opacity-60',
              )}
              onClick={() => onSubmit()}
            >
              <Icon
                name={isSubmitting ? 'tabler:loader-2' : 'tabler:send-2'}
                className={cn(
                  'size-4 shrink-0',
                  isSubmitting && 'animate-spin',
                )}
              />
              <span className='text-13 font-semibold whitespace-nowrap'>
                {t`Submit`}
              </span>
            </button>
          </div>
        )}
      </div>
    </div>
  )
}

Header.displayName = 'Header'
export default Header
