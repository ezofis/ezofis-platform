import { useLingui } from '@lingui/react/macro'
import { Fragment, useRef, useState } from 'react'
import type { RetentionCondition } from '@/api/v6/folder/retention'
import Icon from '@/components/base/icon/Icon'
import Popover from '@/components/base/Popover'
import cn from '@/utils/cn'

const VISIBLE = 2

/**
 * Conditions of a policy as small "field is value" chips joined by and/or, with a hover card that lists every
 * condition in full (long names and values are never cut off there).
 */
export default function ConditionsCell({
  conditions,
  fieldLabel,
  matchType,
  operatorLabel,
}: {
  conditions: RetentionCondition[]
  matchType: 'all' | 'any'
  fieldLabel: (key: string) => string
  operatorLabel: (op: string) => string
}) {
  const { t } = useLingui()
  const [open, setOpen] = useState(false)
  const closeTimer = useRef<number | undefined>(undefined)

  if (conditions.length === 0)
    return (
      <span className='inline-flex items-center gap-1.5 text-[11px] text-gray-9'>
        <Icon className='size-3.5' name='tabler:circle-dashed' />
        {t`No conditions`}
      </span>
    )

  const joiner = matchType === 'any' ? t`or` : t`and`
  const shown = conditions.slice(0, VISIBLE)
  const hidden = conditions.length - shown.length
  const count = conditions.length

  const show = () => {
    window.clearTimeout(closeTimer.current)
    setOpen(true)
  }
  // A short delay lets the pointer move from the cell into the card.
  const hide = () => {
    closeTimer.current = window.setTimeout(() => setOpen(false), 120)
  }

  const chip = (c: RetentionCondition, key: number) => (
    <span
      className='inline-flex max-w-full min-w-0 items-center gap-1 rounded-full border border-gray-3 bg-surface px-2 py-0.5 text-[11px] leading-4 shadow-2xs transition group-hover:border-primary-4'
      key={key}
    >
      <span className='shrink-0 text-gray-10'>{fieldLabel(c.field)}</span>
      <span className='shrink-0 text-gray-9'>{operatorLabel(c.op)}</span>
      <span className='min-w-0 truncate font-semibold text-gray-13'>
        {c.value}
      </span>
    </span>
  )

  return (
    <div onMouseEnter={show} onMouseLeave={hide}>
      <Popover
        offset={6}
        opened={open}
        position='bottom-start'
        width={320}
        target={
          <div className='group flex max-w-[260px] min-w-0 cursor-default flex-col items-start gap-1 py-1'>
            {shown.map((c, i) => (
              <Fragment key={i}>
                {i > 0 && (
                  <span className='pl-2 text-[10px] font-semibold tracking-wide text-gray-9 uppercase'>
                    {joiner}
                  </span>
                )}
                {chip(c, i)}
              </Fragment>
            ))}
            {hidden > 0 && (
              <span className='rounded-full border border-primary-3 bg-primary-2 px-2 py-0.5 text-[11px] font-semibold text-primary-11 transition group-hover:bg-primary-3'>
                {t`+${hidden} more`}
              </span>
            )}
          </div>
        }
      >
        <div
          className='flex flex-col gap-2 p-3'
          onMouseEnter={show}
          onMouseLeave={hide}
        >
          <div className='flex items-center gap-2'>
            <Icon className='size-4 text-primary-9' name='tabler:filter' />
            <span className='text-xs font-semibold text-gray-13'>
              {matchType === 'any'
                ? t`Matches when any of ${count} conditions is true`
                : t`Matches when all ${count} conditions are true`}
            </span>
          </div>
          <div className='flex flex-col'>
            {conditions.map((c, i) => (
              <Fragment key={i}>
                {i > 0 && (
                  <div className='flex items-center gap-2 py-1'>
                    <span className='h-px flex-1 bg-gray-3' />
                    <span
                      className={cn(
                        'rounded px-1.5 text-[10px] font-bold tracking-wide uppercase',
                        matchType === 'any'
                          ? 'bg-orange-2 text-orange-11'
                          : 'bg-primary-2 text-primary-11',
                      )}
                    >
                      {joiner}
                    </span>
                    <span className='h-px flex-1 bg-gray-3' />
                  </div>
                )}
                <div className='flex items-start gap-2 rounded-md px-1.5 py-1 text-xs transition hover:bg-gray-2'>
                  <span className='mt-px inline-flex size-4 shrink-0 items-center justify-center rounded-full bg-gray-3 text-[10px] font-semibold text-gray-11'>
                    {i + 1}
                  </span>
                  <span className='min-w-0 leading-snug break-words'>
                    <span className='text-gray-11'>{fieldLabel(c.field)}</span>{' '}
                    <span className='text-gray-9'>{operatorLabel(c.op)}</span>{' '}
                    <span className='font-semibold text-gray-13'>
                      {c.value}
                    </span>
                  </span>
                </div>
              </Fragment>
            ))}
          </div>
        </div>
      </Popover>
    </div>
  )
}
