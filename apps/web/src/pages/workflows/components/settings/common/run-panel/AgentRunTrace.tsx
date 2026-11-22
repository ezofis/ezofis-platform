import { Icon } from '@iconify/react'
import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import cn from '@/utils/cn'
import {
  hasTechnicalDetail,
  summariseTrace,
  type TraceItem,
} from '../../../../utils/agentRunPanelModel'

const toneIcon = {
  neutral: { cls: 'text-gray-9', icon: 'lucide:circle-dot' },
  success: { cls: 'text-green-10', icon: 'lucide:circle-check' },
  warning: { cls: 'text-orange-10', icon: 'lucide:triangle-alert' },
} as const

type Props = {
  items: TraceItem[]
  /** The run is still going: a "working" line follows the steps. */
  running?: boolean
}

/**
 * What the agent did, one plain sentence per step, collapsed behind a one-line summary. A step opens only when the API sent more than the
 * sentence (raw request and response, for a Tenant Admin or EZOFIS staff); for everyone else a step is just its sentence. Nothing here decides
 * who is an admin.
 */
export default function AgentRunTrace({ items, running }: Props) {
  const { t } = useLingui()
  const [open, setOpen] = useState(false)
  const [openStep, setOpenStep] = useState<null | number>(null)
  const summary = summariseTrace(items)
  const steps = summary.steps
  const warnings = summary.warnings

  return (
    <div className='rounded-lg border border-gray-4' data-testid='run-trace'>
      <button
        aria-expanded={open}
        className='flex w-full items-center justify-between gap-2 px-2.5 py-2 text-left'
        type='button'
        onClick={() => setOpen((v) => !v)}
      >
        <span className='text-12 font-medium text-gray-12'>
          {running ? t`What the agent is doing` : t`What the agent did`}
          <span
            className='ml-2 text-11 font-normal text-gray-10'
            data-testid='trace-summary'
          >
            {steps === 1 ? t`1 step` : t`${steps} steps`}
            {warnings > 0
              ? ` · ${warnings === 1 ? t`1 needs attention` : t`${warnings} need attention`}`
              : ''}
          </span>
        </span>
        <Icon
          icon='lucide:chevron-down'
          aria-hidden
          className={cn(
            'size-4 text-gray-9 transition-transform',
            open && 'rotate-180',
          )}
        />
      </button>
      {open ? (
        <ol
          className='flex flex-col gap-1 border-t border-gray-4 px-2.5 py-2'
          data-testid='run-steps'
        >
          {items.length === 0 ? (
            <li className='text-12 text-gray-10'>{t`Nothing has happened yet.`}</li>
          ) : null}
          {items.map((item) => {
            const tone = toneIcon[item.tone] ?? toneIcon.neutral
            const detail = hasTechnicalDetail(item.step)
            const ms = item.step?.ms
            return (
              <li className='text-12 text-gray-12' key={item.index}>
                <div className='flex items-start gap-2'>
                  <Icon
                    className={cn('mt-0.5 size-4 shrink-0', tone.cls)}
                    icon={tone.icon}
                    aria-hidden
                  />
                  <span className='min-w-0 flex-1 break-words'>
                    {item.text}
                  </span>
                  {detail ? (
                    <button
                      className='shrink-0 text-11 text-primary-9 underline'
                      data-testid='step-detail-toggle'
                      type='button'
                      onClick={() =>
                        setOpenStep((cur) =>
                          cur === item.index ? null : item.index,
                        )
                      }
                    >
                      {openStep === item.index ? t`Hide details` : t`Details`}
                    </button>
                  ) : null}
                </div>
                {detail && openStep === item.index && item.step ? (
                  <div
                    className='mt-1 ml-6 space-y-1 rounded bg-gray-2 p-2'
                    data-testid='step-detail'
                  >
                    <p className='text-11 font-semibold text-gray-11'>{t`Technical details (administrators only)`}</p>
                    {ms != null ? (
                      <p className='text-11 text-gray-10'>{t`Took ${ms} ms`}</p>
                    ) : null}
                    {item.step.extra ? (
                      <pre className='max-h-48 overflow-auto text-11 text-gray-11'>
                        {JSON.stringify(item.step.extra, null, 2)}
                      </pre>
                    ) : null}
                    {item.step.request ? (
                      <pre className='max-h-48 overflow-auto text-11 text-gray-11'>
                        {JSON.stringify(item.step.request, null, 2)}
                      </pre>
                    ) : null}
                    {item.step.response ? (
                      <pre className='max-h-48 overflow-auto text-11 text-gray-11'>
                        {JSON.stringify(item.step.response, null, 2)}
                      </pre>
                    ) : null}
                  </div>
                ) : null}
              </li>
            )
          })}
          {running ? (
            <li
              className='flex items-center gap-2 text-12 text-gray-10'
              data-testid='trace-working'
            >
              <Icon
                className='size-4 animate-spin'
                icon='lucide:loader-circle'
                aria-hidden
              />
              {t`Working...`}
            </li>
          ) : null}
        </ol>
      ) : null}
    </div>
  )
}
