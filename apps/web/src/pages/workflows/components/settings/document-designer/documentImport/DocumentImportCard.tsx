import { useLingui } from '@lingui/react/macro'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import AiBrandIcon from '@/components/common/AiBrandIcon'
import cn from '@/utils/cn'
import type { ImportState, ImportStep } from './useDocumentImport'

interface Props {
  state: ImportState
  onCancel: () => void
}

const ORDER: ImportStep[] = ['read', 'text', 'structure', 'build', 'done']

/** Progress of Upload Document, shown over the top of the pages. */
export default function DocumentImportCard({ state, onCancel }: Props) {
  const { t } = useLingui()
  const steps: { id: ImportStep; label: string }[] = [
    { id: 'read', label: t`Reading your document` },
    { id: 'text', label: t`Finding text, fonts and colours` },
    { id: 'structure', label: t`Detecting lines, boxes, tables and images` },
    { id: 'build', label: t`Building the editable template` },
  ]
  const current = ORDER.indexOf(state.step)
  const done = state.step === 'done'
  const percent = Math.round(state.progress * 100)
  const fileName = state.fileName
  const total = state.total

  return (
    <div
      aria-live='polite'
      className='animate-in fade-in slide-in-from-top-2 pointer-events-auto w-[22rem] max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl border border-primary-5 bg-white shadow-xl duration-200'
      role='status'
    >
      <div className='flex items-center gap-3 px-4 pt-3.5 pb-3'>
        <span
          className={cn(
            'flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary-3',
            !done && 'animate-pulse',
          )}
        >
          <AiBrandIcon className='size-5' />
        </span>
        <div className='min-w-0 flex-1'>
          <div
            className={cn(
              'truncate text-14 font-semibold',
              done ? 'text-gray-12' : 'text-shade-loading',
            )}
          >
            {done ? t`Template ready` : t`AI is building your template`}
          </div>
          <div className='truncate text-12 text-gray-10' title={fileName}>
            {fileName}
          </div>
        </div>
        {!done && (
          <Button
            label={t`Cancel`}
            size='xs'
            variant='ghost'
            onClick={onCancel}
          />
        )}
      </div>

      <div className='mx-4 h-1.5 overflow-hidden rounded-full bg-gray-3'>
        <div
          className='h-full rounded-full bg-primary-9 transition-[width] duration-300 ease-out'
          style={{ width: `${percent}%` }}
        />
      </div>

      <ol className='space-y-2 px-4 pt-3 pb-4'>
        {steps.map((step, i) => {
          const index = ORDER.indexOf(step.id)
          const isDone = current > index
          const active = current === index
          return (
            <li className='flex items-start gap-2.5' key={step.id}>
              <span className='mt-0.5 flex size-4 shrink-0 items-center justify-center'>
                {isDone ? (
                  <Icon
                    className='animate-in zoom-in size-4 text-green-10 duration-200'
                    name='lucide:circle-check'
                  />
                ) : active ? (
                  <AiBrandIcon className='animate-spin-slow size-4' />
                ) : (
                  <span className='size-1.5 rounded-full bg-gray-6' />
                )}
              </span>
              <div className='min-w-0'>
                <div
                  className={cn(
                    'text-13',
                    isDone && 'text-gray-11',
                    active && 'font-medium text-gray-12',
                    !isDone && !active && 'text-gray-9',
                  )}
                >
                  {step.label}
                </div>
                {active && state.detail && (
                  <div className='text-12 text-gray-10 tabular-nums'>
                    {state.detail}
                  </div>
                )}
                {i === steps.length - 1 && done && (
                  <div className='text-12 text-gray-10'>
                    {t`${total} elements placed. Everything is editable.`}
                  </div>
                )}
              </div>
            </li>
          )
        })}
      </ol>
    </div>
  )
}
