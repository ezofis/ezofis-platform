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
    <section className='flex shrink-0 flex-col overflow-hidden rounded-xl border border-wf-ai/30 bg-surface'>
      <button
        aria-expanded={isOpen}
        className='flex items-center gap-2.5 bg-wf-ai-tint/60 px-3.5 py-2.5 text-left transition-colors duration-150 hover:bg-wf-ai-tint active:bg-wf-ai-tint'
        type='button'
        onClick={onToggle}
      >
        <span className='flex size-7 shrink-0 items-center justify-center rounded-lg border border-wf-ai/30 bg-surface'>
          <AiBrandIcon className='size-4' variant='outline-teal' />
        </span>
        <span className='flex min-w-0 flex-1 flex-col'>
          <span className='text-13 font-semibold text-gray-13'>
            {t`EZOFIS AI`}
          </span>
          <span className='truncate text-12 text-wf-ai-text'>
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
            'size-4 text-wf-ai-text transition-transform duration-200',
            isOpen && 'rotate-180',
          )}
        />
      </button>

      {isOpen && (
        <div className='animate-in fade-in flex flex-col gap-2.5 border-t border-wf-ai/20 px-3.5 py-3 duration-200'>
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
                    className='bg-wf-ai-text hover:bg-wf-ai-text/90'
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
            <span className='rounded-lg border border-wf-line bg-wf-surface px-3 py-2.5 text-13 text-wf-ink'>
              {t`Setup looks good.`}
            </span>
          )}

          <form
            className='flex items-center gap-1.5 rounded-lg border border-wf-input bg-surface py-1 pr-1 pl-2.5 focus-within:border-wf-label/50'
            onSubmit={(e) => {
              e.preventDefault()
              send()
            }}
          >
            <input
              aria-label={t`Ask AI to change this step`}
              className='h-8 min-w-0 flex-1 bg-transparent text-13 text-gray-13 outline-none placeholder:text-gray-9 focus-visible:shadow-none! focus-visible:outline-none'
              placeholder={t`Ask AI to change this step, e.g. “make it due in 2 days”`}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
            />
            <IconButton
              ariaLabel={t`Send`}
              className='bg-wf-ai-text text-white hover:bg-wf-ai-text/90 disabled:bg-wf-ai-text/35 disabled:text-white'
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
