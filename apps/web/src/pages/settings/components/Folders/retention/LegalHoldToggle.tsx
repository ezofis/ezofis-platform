import { useLingui } from '@lingui/react/macro'
import { retentionErrorMessage } from '@/api/v6/folder/retention'
import Icon from '@/components/base/icon/Icon'
import showToast from '@/components/base/toast/showToast'
import Tooltip from '@/components/base/Tooltip'
import authUserStore from '@/stores/authUserStore'
import cn from '@/utils/cn'
import { isAdminRole } from '@/utils/sessionPermissions'
import { useLegalHold, useRetentionItemState } from './queries'

/**
 * Legal hold switch for one document (admins only). While the hold is on, no retention
 * rule can hide or delete the document, and any request waiting for approval is cancelled.
 */
export default function LegalHoldToggle({
  itemId,
  repositoryId,
}: {
  itemId: string
  repositoryId: string
}) {
  const { t } = useLingui()
  const isAdmin = isAdminRole(authUserStore((state) => state.session?.role))
  const state = useRetentionItemState(repositoryId, itemId, isAdmin)
  const hold = useLegalHold(repositoryId)

  if (!isAdmin || !repositoryId || !itemId || state.isError) return null

  const on = Boolean(state.data?.legalHold)
  const toggle = () =>
    hold.mutate(
      { itemId, on: !on },
      {
        onError: (error) =>
          showToast({
            message: retentionErrorMessage(
              error,
              t`The legal hold could not be changed.`,
            ),
            variant: 'error',
          }),
        onSuccess: (next) => {
          void state.refetch()
          showToast({
            message: next.legalHold
              ? t`Legal hold placed. Retention rules will not touch this document.`
              : t`Legal hold released.`,
            variant: 'success',
          })
        },
      },
    )

  return (
    <Tooltip
      position='bottom'
      content={
        on
          ? t`On legal hold: no retention rule can archive or delete this document. Click to release.`
          : t`Put on legal hold so no retention rule can archive or delete this document.`
      }
    >
      <button
        aria-label={on ? t`Release legal hold` : t`Place legal hold`}
        aria-pressed={on}
        disabled={state.isLoading || hold.isPending}
        type='button'
        className={cn(
          'inline-flex h-8 items-center justify-center gap-1.5 rounded-lg border px-2.5 text-[13px] font-semibold transition-all hover:shadow-sm active:scale-95 disabled:cursor-not-allowed disabled:opacity-50 sm:px-3.5',
          on
            ? 'border-orange-3 bg-orange-2 text-orange-11 hover:bg-orange-3'
            : 'border-gray-3 bg-surface text-gray-11 hover:border-gray-5 hover:bg-gray-2 hover:text-gray-13',
        )}
        onClick={toggle}
      >
        <Icon
          className='size-4'
          name={on ? 'tabler:lock' : 'tabler:lock-open'}
        />
        <span className='hidden sm:inline'>
          {on ? t`On legal hold` : t`Legal hold`}
        </span>
      </button>
    </Tooltip>
  )
}
