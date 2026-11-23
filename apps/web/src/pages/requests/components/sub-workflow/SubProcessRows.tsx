import { useLingui } from '@lingui/react/macro'
import dayjs from 'dayjs'
import Icon from '@/components/base/icon/Icon'
import Tooltip from '@/components/base/Tooltip'
import {
  getSubProcessStatus,
  SUB_PROCESS_STATUS_META,
  type SubProcessRow,
  type SubProcessStatus,
} from '@/features/sub-workflow'
import {
  formatRunningSeconds,
  formatRunningTime,
} from '@/pages/requests/utils/formatRunningTime'
import cn from '@/utils/cn'
import { parseUtcDate } from '@/utils/utcDate'
import useOpenLinkedRequest from '../../hooks/useOpenLinkedRequest'

// The row follows the main request card (GenericGridCard): a round status
// icon, the request number with its stage pill, the form's preview values
// under it, then raised by / date and the time since the last action.

// Stage pill colour: purple (like the request's own stage pill) while the
// sub-process is in progress, green when completed, red when force-closed.
const PILL_TONE: Record<SubProcessStatus, string> = {
  completed: 'border-green-3 bg-green-2 text-green-11',
  forceClosed: 'border-red-3 bg-red-2 text-red-11',
  running: 'border-purple-4 bg-purple-3 text-purple-11',
}

const ICON_TONE: Record<SubProcessStatus, { bg: string; text: string }> = {
  completed: { bg: 'bg-green-2', text: 'text-green-9' },
  forceClosed: { bg: 'bg-red-2', text: 'text-red-9' },
  running: { bg: 'bg-orange-2', text: 'text-orange-9' },
}

// Same tones as the main card's "time since last action" pill.
const AGE_TONE: Record<SubProcessStatus, string> = {
  completed: 'border-green-3 bg-green-1 text-green-11',
  forceClosed: 'border-red-3 bg-red-1 text-red-11',
  running: 'border-orange-3 bg-orange-1 text-orange-11',
}

interface Props {
  rows: SubProcessRow[]
}

// The child requests of a list row, shown inline under its card (no overlay).
// Clicking one opens that child in place.
const SubProcessRows = ({ rows }: Props) => {
  const { t } = useLingui()
  const { open, openingId } = useOpenLinkedRequest()

  const statusLabel: Record<SubProcessStatus, string> = {
    completed: t`Completed`,
    forceClosed: t`Force Closed`,
    running: t`In-progress`,
  }

  return (
    <div className='relative mt-1.5 mb-1 ml-6 pl-4 before:absolute before:top-0 before:bottom-3 before:left-0 before:w-0.5 before:rounded-full before:bg-primary-5/40 sm:ml-8 sm:pl-5'>
      <ul className='space-y-2'>
        {rows.map((row) => {
          const status = getSubProcessStatus(row)
          const isOpening = openingId === String(row.processId)
          // In-progress rows show the stage they are on; finished ones the outcome.
          const pill = status === 'running' ? row.stage : statusLabel[status]
          const isTerminal = status === 'completed'
          const raisedAt = row.raisedAt ? parseUtcDate(row.raisedAt) : null
          const lastActionAge =
            typeof row.duration === 'number'
              ? formatRunningSeconds(row.duration)
              : formatRunningTime(row.raisedAt)
          const tone = ICON_TONE[status]
          return (
            <li className='relative' key={`${row.subWorkflowId}:${row.processId}`}>
              {/* Connector elbow leading from parent line to this sub-ticket */}
              <div className='absolute -left-4 top-5 h-px w-4 bg-primary-5/40 sm:-left-5 sm:w-5' />
              <button
                className='group/sub flex w-full cursor-pointer items-center gap-3 rounded-xl border border-gray-3 bg-surface p-3.5 text-left transition-all duration-200 hover:border-primary-4 hover:shadow-xs active:scale-[0.995] disabled:cursor-wait disabled:opacity-60'
                disabled={Boolean(openingId)}
                title={statusLabel[status]}
                type='button'
                onClick={(e) => {
                  e.stopPropagation()
                  open({
                    instanceId: row.processId,
                    workflowId: row.subWorkflowId,
                  })
                }}
              >
                <div
                  className={cn(
                    'flex size-8 shrink-0 items-center justify-center rounded-full',
                    isOpening ? 'bg-primary-2' : tone.bg,
                  )}
                >
                  <Icon
                    className={cn(
                      'size-4',
                      isOpening ? 'animate-spin text-primary-9' : tone.text,
                    )}
                    name={
                      isOpening
                        ? 'tabler:loader-2'
                        : SUB_PROCESS_STATUS_META[status].icon
                    }
                  />
                </div>

                <div className='min-w-0 flex-1 overflow-hidden'>
                  {/* Top row: Request No, Stage pill, Sub-workflow name tag */}
                  <div className='flex min-w-0 flex-nowrap items-center gap-2.5'>
                    <Tooltip
                      className='min-w-0 shrink'
                      color='white'
                      content={row.requestNo}
                      position='bottom-start'
                    >
                      <h4 className='min-w-0 truncate text-[14px] font-medium tracking-tight whitespace-nowrap text-[var(--text-primary)] transition-colors group-hover/sub:text-[var(--primary-9)] group-hover/sub:underline'>
                        {row.requestNo}
                      </h4>
                    </Tooltip>
                    {pill ? (
                      <span
                        className={cn(
                          'inline-flex shrink-0 items-center rounded-md border px-2 py-0.5 text-[11px] font-semibold transition-colors',
                          isTerminal
                            ? 'border-green-3 bg-green-1 text-green-11'
                            : 'border-purple-3 bg-purple-1 text-purple-11',
                        )}
                      >
                        {pill}
                      </span>
                    ) : null}
                    {row.subWorkflowName ? (
                      <span className='inline-flex shrink-0 items-center gap-1 rounded-full border border-gray-4 bg-gray-2 px-2 py-0.5 text-[11px] font-medium text-gray-11'>
                        <Icon className='size-3 text-gray-7' name='tabler:sitemap' />
                        <span className='max-w-[130px] truncate'>{row.subWorkflowName}</span>
                      </span>
                    ) : null}
                  </div>

                  {/* Preview Fields identical format to GenericGridCard */}
                  {row.preview?.length ? (
                    <div className='mt-1.5 flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 overflow-hidden'>
                      {row.preview.map((field, idx) => (
                        <span
                          className='flex max-w-full min-w-0 items-center gap-1.5'
                          key={`${field.label}:${idx}`}
                          title={field.label || undefined}
                        >
                          {idx > 0 && (
                            <span className='shrink-0 text-gray-6'>·</span>
                          )}
                          <div className='min-w-0 truncate text-11 font-medium text-gray-10'>
                            {field.value}
                          </div>
                        </span>
                      ))}
                    </div>
                  ) : null}
                </div>

                {/* Right side: Raised by, date, duration */}
                <div className='hidden shrink-0 items-center gap-5 text-12 md:flex'>
                  <div className='flex flex-col items-end gap-0.5 text-right'>
                    {row.raisedBy ? (
                      <Tooltip
                        content={`Raised By: ${row.raisedBy}`}
                        position='bottom'
                      >
                        <div className='flex items-center gap-1.5 font-medium text-gray-11'>
                          <Icon
                            className='size-3.5 text-gray-8'
                            name='tabler:user'
                          />
                          <span className='max-w-[150px] truncate'>
                            {row.raisedBy}
                          </span>
                        </div>
                      </Tooltip>
                    ) : null}
                    {raisedAt ? (
                      <Tooltip
                        content={`Raised Date: ${dayjs(raisedAt).format('DD-MMM-YYYY hh:mm A')}`}
                        position='bottom'
                      >
                        <div className='flex items-center gap-1 text-11 text-gray-9'>
                          <Icon
                            className='size-3 text-gray-7'
                            name='tabler:calendar'
                          />
                          <span>
                            {dayjs(raisedAt).format('DD-MMM-YYYY hh:mm A')}
                          </span>
                        </div>
                      </Tooltip>
                    ) : null}
                  </div>
                  {lastActionAge ? (
                    <span
                      className={cn(
                        'inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-11 font-semibold',
                        AGE_TONE[status],
                      )}
                    >
                      <Icon
                        className='size-3'
                        name={
                          status === 'completed'
                            ? 'tabler:circle-check'
                            : 'tabler:clock'
                        }
                      />
                      <span>{lastActionAge}</span>
                    </span>
                  ) : null}
                </div>

                <Icon
                  className='size-4 shrink-0 text-gray-6 transition-colors group-hover/sub:text-gray-9'
                  name='tabler:chevron-right'
                />
              </button>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

export default SubProcessRows
