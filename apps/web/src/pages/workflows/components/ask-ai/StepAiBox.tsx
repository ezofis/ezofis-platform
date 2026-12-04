import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import Icon from '@/components/base/icon/Icon'
import AiBrandIcon from '@/components/common/AiBrandIcon'
import cn from '@/utils/cn'
import type { PanelIssue } from '../panel-shell/types'
import showNotConnected from './showNotConnected'

interface Props<TabId extends string> {
  /** Hidden ones stay hidden until the panel is opened again. */
  dismissed: string[]
  isOpen: boolean
  issues: PanelIssue<TabId>[]
  onDismiss: (message: string) => void
  onFix: (tab: TabId) => void
  onToggle: () => void
}

/**
 * "EZOFIS AI" at the top of a step's panel: suggests what to finish on this
 * step and takes a request in plain words. UI only for now: sending shows a
 * "not connected yet" toast.
 */
export default function StepAiBox<TabId extends string>({
  dismissed,
  isOpen,
  issues,
  onDismiss,
  onFix,
  onToggle,
}: Props<TabId>) {
  const { t } = useLingui()
  const [draft, setDraft] = useState('')
  const suggestions = issues
    .filter((i) => !dismissed.includes(i.message))
    .slice(0, 2)
  const suggestionCount = suggestions.length

  const send = () => {
    if (!draft.trim()) return
    showNotConnected()
    setDraft('')
  }

  return (
    <section className='flex shrink-0 flex-col rounded-xl border border-primary-4 bg-surface'>
      <button
        aria-expanded={isOpen}
        className='flex items-center gap-2.5 rounded-xl px-3.5 py-3 text-left transition-colors duration-150 hover:bg-primary-1'
        type='button'
        onClick={onToggle}
      >
        <span className='flex size-7 shrink-0 items-center justify-center rounded-lg bg-primary-2'>
          <AiBrandIcon className='size-4' />
        </span>
        <span className='flex min-w-0 flex-1 flex-col'>
          <span className='text-13 font-semibold text-gray-13'>
            {t`EZOFIS AI`}
          </span>
          <span className='truncate text-12 text-gray-10'>
            {suggestions.length
              ? suggestions.length === 1
                ? t`1 suggestion for this step`
                : t`${suggestionCount} suggestions for this step`
              : t`Watching this step for issues`}
          </span>
        </span>
        <Icon
          name='lucide:chevron-down'
          className={cn(
            'size-4 text-gray-10 transition-transform duration-200',
            isOpen && 'rotate-180',
          )}
        />
      </button>

      {isOpen && (
        <div className='animate-in fade-in flex flex-col gap-2.5 border-t border-gray-3 px-3.5 py-3 duration-200'>
          {suggestions.length ? (
            suggestions.map((issue) => (
              <div
                className='flex flex-col gap-2 rounded-lg border border-orange-6 bg-orange-1 p-2.5'
                key={issue.message}
              >
                <span className='text-13 text-gray-12 first-letter:uppercase'>
                  {issue.message}
                </span>
                <div className='flex gap-2'>
                  <Button
                    color='primary'
                    size='xs'
                    onClick={() => onFix(issue.tab)}
                  >
                    {t`Show me`}
                  </Button>
                  <Button
                    color='gray'
                    size='xs'
                    variant='ghost'
                    onClick={() => onDismiss(issue.message)}
                  >
                    {t`Not now`}
                  </Button>
                </div>
              </div>
            ))
          ) : (
            <span className='text-13 text-gray-10'>
              {t`Nothing to suggest here. I'll speak up if something changes.`}
            </span>
          )}

          <form
            className='flex items-center gap-1.5 rounded-lg border border-gray-4 bg-surface py-1 pr-1 pl-2.5 focus-within:border-primary-7'
            onSubmit={(e) => {
              e.preventDefault()
              send()
            }}
          >
            <input
              aria-label={t`Ask AI to change this step`}
              className='h-8 min-w-0 flex-1 bg-transparent text-13 text-gray-13 outline-none placeholder:text-gray-9'
              placeholder={t`Ask AI to change this step, e.g. “make it due in 2 days”`}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
            />
            <IconButton
              ariaLabel={t`Send`}
              color='primary'
              disabled={!draft.trim()}
              icon='lucide:arrow-up'
              size='sm'
              tooltip={t`Send`}
              type='submit'
              variant='solid'
            />
          </form>
        </div>
      )}
    </section>
  )
}
