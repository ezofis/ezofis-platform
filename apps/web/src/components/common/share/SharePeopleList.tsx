import { useLingui } from '@lingui/react/macro'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import Icon from '@/components/base/icon/Icon'
import InputCheckbox from '@/components/base/inputs/InputCheckbox'
import InputDate from '@/components/base/inputs/InputDate'
import cn from '@/utils/cn'
import {
  maxGuestExpiry,
  minGuestExpiry,
  type ShareRecipientKind,
} from './shareRecipients'

export type ShareLicences = { available: number; total: number }

export type SharePerson = {
  /** New user only: also add them to the organization's user list. */
  addToUserList?: boolean
  /** A change is being saved: show a spinner and ignore clicks. */
  busy?: boolean
  email: string
  /** Guest only: last day the link works (yyyy-mm-dd). */
  expiresAt?: string
  key: string
  kind: 'owner' | ShareRecipientKind
  name: string
  /** Chosen but not shared yet. */
  pending?: boolean
  /** Role (and removal, expiry) can't be changed from here. */
  readOnly?: boolean
  role: string
  /** Options for this person; falls back to the list's role options. */
  roleOptions?: SharePersonRole[]
  you?: boolean
}

export type SharePersonRole = { id: string; name: string }

type Props = {
  /** Admins can add a new user to the user list while sharing. */
  canAddUsers?: boolean
  licences?: null | ShareLicences
  people: SharePerson[]
  roleOptions: SharePersonRole[]
  onAddToUserListChange: (key: string, value: boolean) => void
  onExpiryChange: (key: string, value: string) => void
  onRemove: (key: string) => void
  onRoleChange: (key: string, role: string) => void
}

const initialsOf = (name: string, email: string) => {
  const source = (name || email).trim()
  const parts = source.split(/[\s._@-]+/).filter(Boolean)
  if (parts.length >= 2) return `${parts[0][0]}${parts[1][0]}`.toUpperCase()
  return source.slice(0, 2).toUpperCase()
}

const Badge = ({ className, label }: { className: string; label: string }) => (
  <span
    className={cn(
      'shrink-0 rounded-full px-2 py-px text-[10px] leading-4 font-semibold whitespace-nowrap',
      className,
    )}
  >
    {label}
  </span>
)

/** Compact "View only ⌄" menu. The list scrolls, so the menu is fixed-positioned. */
const RoleMenu = ({
  busy,
  options,
  removeLabel,
  value,
  onChange,
  onRemove,
}: {
  busy?: boolean
  options: SharePersonRole[]
  removeLabel: string
  value: string
  onChange: (id: string) => void
  onRemove: () => void
}) => {
  const [rect, setRect] = useState<DOMRect | null>(null)
  const ref = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const current = options.find((option) => option.id === value)

  useEffect(() => {
    if (!rect) return
    const close = (event: Event) => {
      const target = event.target as Node
      if (
        event.type === 'mousedown' &&
        (ref.current?.contains(target) || menuRef.current?.contains(target))
      )
        return
      setRect(null)
    }
    const closeOnWheel = (event: Event) => {
      if (!menuRef.current?.contains(event.target as Node)) setRect(null)
    }
    document.addEventListener('mousedown', close)
    window.addEventListener('wheel', closeOnWheel, { passive: true })
    window.addEventListener('resize', closeOnWheel)
    return () => {
      document.removeEventListener('mousedown', close)
      window.removeEventListener('wheel', closeOnWheel)
      window.removeEventListener('resize', closeOnWheel)
    }
  }, [rect])

  return (
    <>
      <button
        disabled={busy}
        ref={ref}
        type='button'
        className={cn(
          'flex h-[18px] cursor-pointer items-center gap-1 rounded-md pr-1 pl-1.5 text-[13px] leading-[18px] font-semibold whitespace-nowrap text-gray-12 transition-colors hover:bg-surface-raised active:scale-95',
          rect && 'bg-surface-raised',
        )}
        onClick={() =>
          setRect(rect ? null : ref.current?.getBoundingClientRect() || null)
        }
      >
        {current?.name || value}
        {busy ? (
          <Icon
            className='size-3.5 animate-spin text-gray-9'
            name='fa:spinner'
          />
        ) : (
          <Icon className='size-3.5 text-gray-9' name='lucide:chevron-down' />
        )}
      </button>
      {rect &&
        createPortal(
          <div
            className='share-role-dropdown fixed z-[10000] min-w-[132px] rounded-lg border border-gray-3 bg-surface-raised p-1 shadow-lg'
            ref={menuRef}
            style={{
              left: Math.max(8, rect.right - 132),
              top: rect.bottom + 4,
            }}
          >
            {options.map((option) => (
              <button
                className='flex w-full cursor-pointer items-center justify-between gap-3 rounded-md px-2.5 py-1.5 text-left text-[13px] font-medium text-gray-13 transition-colors hover:bg-gray-2'
                key={option.id}
                type='button'
                onClick={() => {
                  onChange(option.id)
                  setRect(null)
                }}
              >
                {option.name}
                {option.id === value && (
                  <Icon
                    className='size-3.5 text-primary-9'
                    name='lucide:check'
                  />
                )}
              </button>
            ))}
            <div className='my-1 border-t border-gray-3' />
            <button
              type='button'
              className={cn(
                'flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[13px] font-medium text-red-9',
                'transition-colors hover:bg-red-2',
              )}
              onClick={() => {
                onRemove()
                setRect(null)
              }}
            >
              <Icon className='size-3.5' name='lucide:trash-2' />
              {removeLabel}
            </button>
          </div>,
          document.body,
        )}
    </>
  )
}

/** "Ends 02-Jan-2027 ✎": plain text; click it (or the pencil) to pick another date. */
const EndsEditor = ({
  busy,
  editable,
  label,
  value,
  onChange,
}: {
  busy?: boolean
  editable: boolean
  label: string
  value?: string
  onChange: (value: string) => void
}) => {
  const [editing, setEditing] = useState(false)
  const boxRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (editing) boxRef.current?.querySelector('input')?.focus()
  }, [editing])
  const shown = value ? formatShareDate(value) : '-'

  if (editing) {
    return (
      <div className='flex h-4 items-center gap-1.5 text-[11.5px] text-gray-10'>
        {label}
        <div
          className='w-[124px] [&_input]:!h-6 [&_input]:!min-h-6 [&_input]:!text-[12px]'
          ref={boxRef}
        >
          <InputDate
            maxDate={maxGuestExpiry()}
            minDate={minGuestExpiry()}
            popoverProps={{ zIndex: 10000, onClose: () => setEditing(false) }}
            value={value || null}
            onChange={(next) => {
              if (next) onChange(next)
              setEditing(false)
            }}
          />
        </div>
      </div>
    )
  }

  if (!editable) {
    return (
      <span className='flex h-4 items-center gap-1 px-1.5 text-[11.5px] leading-4 text-gray-10'>
        {label}
        <span className='font-semibold text-gray-13'>{shown}</span>
      </span>
    )
  }

  return (
    <button
      disabled={busy}
      type='button'
      className={cn(
        'group flex h-4 cursor-pointer items-center gap-1 rounded px-1.5 text-[11.5px] leading-4 text-gray-10 transition-colors',
        'hover:bg-surface-raised hover:text-gray-13',
      )}
      onClick={() => setEditing(true)}
    >
      {label}
      <span className='font-semibold text-gray-13'>{shown}</span>
      {busy ? (
        <Icon className='size-3 animate-spin' name='fa:spinner' />
      ) : (
        <Icon
          className='size-3 opacity-0 transition-opacity group-hover:opacity-70'
          name='lucide:pencil'
        />
      )}
    </button>
  )
}

const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
]

/** yyyy-mm-dd → 02-Jan-2027 */
const formatShareDate = (value: string) => {
  const [year, month, day] = value.split('-')
  return `${day}-${MONTHS[Number(month) - 1] || month}-${year}`
}

const SectionTitle = ({
  count,
  hint,
  icon,
  label,
  tone = 'neutral',
}: {
  count: number
  hint?: string
  icon: string
  label: string
  tone?: 'neutral' | 'primary'
}) => (
  <li
    className={cn(
      'flex items-center gap-1.5 px-4 pt-2.5 pb-1.5 text-[11px] font-semibold tracking-wide uppercase',
      tone === 'primary' ? 'text-primary-11' : 'text-gray-10',
    )}
  >
    <Icon className='size-3.5' name={icon} />
    {label}
    <span
      className={cn(
        'rounded-full px-1.5 text-[11px] leading-4',
        tone === 'primary' ? 'bg-primary-3' : 'bg-gray-3',
      )}
    >
      {count}
    </span>
    {hint && (
      <span
        className={cn(
          'ml-auto text-[11.5px] font-normal tracking-normal whitespace-nowrap normal-case',
          tone === 'primary' ? 'text-primary-11' : 'text-gray-10',
        )}
      >
        {hint}
      </span>
    )}
  </li>
)

/**
 * "People with access" for the Share popovers (request page and document view). People just chosen sit under
 * "Ready to share"; everyone else (owner first) under "Already has access". New users can be added to the user
 * list (admins), guests get an access end date, and anyone the current user shared with can be changed or removed.
 */
const SharePeopleList = ({
  canAddUsers = false,
  licences,
  people,
  roleOptions,
  onAddToUserListChange,
  onExpiryChange,
  onRemove,
  onRoleChange,
}: Props) => {
  const { t } = useLingui()

  const available = licences?.available ?? 0
  const total = licences?.total ?? 0
  const licenceText =
    available > 0
      ? t`· ${available} of ${total} licences available`
      : t`· No licences left (${total} of ${total} used)`

  if (people.length === 0) {
    return (
      <p className='px-3 py-6 text-center text-[12px] text-gray-9'>
        {t`Search for people to share with`}
      </p>
    )
  }

  const removeAccess = t`Remove access`
  const removeFromList = t`Remove from list`
  const pending = people.filter((person) => person.pending)
  const existing = people.filter((person) => !person.pending)

  const renderPerson = (person: SharePerson) => {
    const options = person.roleOptions || roleOptions
    const isOwner = person.kind === 'owner'
    const canChange = !isOwner && !person.readOnly
    const roleName =
      options.find((option) => option.id === person.role)?.name || person.role

    return (
      <li
        key={person.key}
        className={cn(
          'relative grid grid-cols-[36px_minmax(0,1fr)_auto] items-center gap-x-3 border-t border-gray-2 px-4 py-2 transition-colors hover:bg-gray-2/40',
          person.pending &&
            'animate-[share-row-in_0.35s_ease-out] bg-primary-2/50 before:absolute before:inset-y-0 before:left-0 before:w-[3px] before:bg-primary-9 hover:bg-primary-2/70',
        )}
      >
        <span
          className={cn(
            'relative flex size-9 items-center justify-center rounded-full text-[12px] font-semibold text-primary-11',
            person.pending ? 'bg-primary-4' : 'bg-primary-3',
          )}
        >
          {initialsOf(person.name, person.email)}
          {(person.pending || isOwner) && (
            <span className='absolute -top-1 -right-1 flex size-4 items-center justify-center rounded-full border-2 border-white bg-primary-9 text-white'>
              <Icon
                className='size-2.5'
                name={isOwner ? 'lucide:crown' : 'lucide:plus'}
              />
            </span>
          )}
        </span>

        <div className='min-w-0'>
          <p className='flex h-[18px] items-center gap-1.5 text-[13px] leading-[18px] font-semibold text-gray-13'>
            <span className='truncate' title={person.name}>
              {person.name}
              {person.you ? ` ${t`(you)`}` : ''}
            </span>
            {person.kind === 'new-user' && (
              <Badge
                className='border border-green-5 bg-green-2 text-green-11'
                label={t`New user`}
              />
            )}
            {person.kind === 'guest' && (
              <Badge
                className='border border-secondary-5 bg-secondary-3 text-secondary-11'
                label={t`Guest`}
              />
            )}
          </p>
          <p
            className='truncate text-[12px] leading-4 text-gray-10'
            title={person.email}
          >
            {person.email}
          </p>
        </div>

        {isOwner ? (
          <span className='flex h-6 items-center gap-1 rounded-full border border-primary-5 bg-primary-2 px-2.5 text-[12px] font-semibold text-primary-11'>
            <Icon className='size-3' name='lucide:crown' />
            {t`Owner`}
          </span>
        ) : (
          <div className='grid grid-rows-[18px_16px] items-center justify-items-end'>
            {canChange ? (
              <RoleMenu
                busy={person.busy}
                options={options}
                removeLabel={person.pending ? removeFromList : removeAccess}
                value={person.role}
                onChange={(id) => onRoleChange(person.key, id)}
                onRemove={() => onRemove(person.key)}
              />
            ) : (
              <span className='px-1.5 text-[13px] leading-[18px] font-semibold text-gray-11'>
                {roleName}
              </span>
            )}
            <EndsEditor
              busy={person.busy}
              editable={canChange}
              label={t`Ends`}
              value={person.expiresAt}
              onChange={(value) => onExpiryChange(person.key, value)}
            />
          </div>
        )}

        {person.kind === 'new-user' && person.pending && canAddUsers && (
          <label className='col-span-2 col-start-2 mt-2 flex w-fit cursor-pointer items-center gap-2 text-[12px] font-medium text-gray-13'>
            <InputCheckbox
              checked={Boolean(person.addToUserList)}
              className='cursor-pointer'
              onChange={() =>
                onAddToUserListChange(person.key, !person.addToUserList)
              }
            />
            {t`Add to user list`}
            {licences ? (
              <span className='font-normal text-gray-10'>{licenceText}</span>
            ) : null}
          </label>
        )}
      </li>
    )
  }

  return (
    <ul className='ez-scrollbar flex max-h-[clamp(140px,calc(100vh-560px),320px)] [scrollbar-width:thin] [scrollbar-color:var(--gray-6)_transparent] flex-col overflow-y-auto overscroll-contain'>
      {pending.length > 0 && (
        <SectionTitle
          count={pending.length}
          hint={t`Sent when you click Share`}
          icon='lucide:circle-plus'
          label={t`Ready to share`}
          tone='primary'
        />
      )}
      {pending.map(renderPerson)}
      {existing.length > 0 && (
        <SectionTitle
          count={existing.length}
          icon='lucide:users'
          label={t`Already has access`}
        />
      )}
      {existing.map(renderPerson)}
    </ul>
  )
}

SharePeopleList.displayName = 'SharePeopleList'
export default SharePeopleList
