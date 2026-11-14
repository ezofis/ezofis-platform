import { msg } from '@lingui/core/macro'
import { useLingui } from '@lingui/react/macro'
import { normalizeActions, ROLE_ACTIONS } from '@/api/v6/roleActions'

const ACTION_LABELS = {
  approve: msg`Approve`,
  create: msg`Create`,
  delete: msg`Delete`,
  edit: msg`Edit`,
  export: msg`Export`,
  manage: msg`Manage`,
  view: msg`View`,
}

/** The seven action chips of one category (Agent Builder) in the roles matrix. */
export default function RoleActionChips({
  actions,
  categoryName,
  onToggle,
}: {
  actions: string[]
  categoryName: string
  onToggle: (action: string) => void
}) {
  const { i18n, t } = useLingui()
  const held = new Set(normalizeActions(actions))

  return (
    <div
      aria-label={t`${categoryName} actions`}
      className='flex flex-wrap gap-2'
      role='group'
    >
      {ROLE_ACTIONS.map((action) => {
        const on = held.has(action)
        return (
          <button
            aria-pressed={on}
            data-action={action}
            key={action}
            type='button'
            className={[
              'rounded-full border px-3 py-1 text-12 font-medium transition',
              on
                ? 'border-[var(--primary-9)] bg-[var(--primary-9)] text-white'
                : 'border-[var(--border-default)] bg-surface text-[var(--gray-11)] hover:bg-[var(--primary-2)]',
            ].join(' ')}
            onClick={() => onToggle(action)}
          >
            {i18n._(ACTION_LABELS[action])}
          </button>
        )
      })}
    </div>
  )
}
